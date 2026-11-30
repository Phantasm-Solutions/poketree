import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

// Runs the real migrations in an in-process Postgres with the pieces of Supabase they rely on:
// the anon/authenticated roles, their default table grants, and auth.jwt() reading the request's claims.
const dir = new URL('../migrations/', import.meta.url);
const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable
    as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.jwt() to anon, authenticated;
`;

let db: PGlite;
let clubA: string;
let clubB: string;

/** Run queries as a phone: anonymous, or signed in to a club. */
async function as<T>(club: string | null, sql: string): Promise<T[]> {
  await db.exec('begin');
  try {
    await db.exec(club ? 'set local role authenticated' : 'set local role anon');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(club ? { club_id: club } : {})]);
    return (await db.query<T>(sql)).rows;
  } finally {
    await db.exec('rollback');
  }
}

const match = (club: string) => `insert into public.matches
  (club_id, player_a_name, player_b_name, player_a_device, player_b_device, score_a, score_b, winner, ended_by, started_at)
  values ('${club}', '[0,1]', '"Kind Tiger"', 'dev-a', 'dev-b', 5, 3, 'a', 'score', now() - interval '5 minutes')`;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
  // Supabase grants table access to these roles by default; RLS is what limits them.
  await db.exec('grant all on all tables in schema public to anon, authenticated');
  [clubA, clubB] = (await db.query<{ id: string }>(
    `insert into public.clubs (slug, name_en, name_ar) values ('a', 'A', 'أ'), ('b', 'B', 'ب') returning id`)).rows.map((r) => r.id);
  await db.exec(match(clubA));
  await db.exec(match(clubA));
  await db.exec(match(clubB));
  for (const [club, no, phone] of [[clubA, 'A100', '+201000000001'], [clubA, 'A200', '+201000000002'], [clubB, 'B100', '+201000000003']]) {
    await db.exec(`insert into public.members (club_id, member_no, phone, name, char)
      values ('${club}', '${no}', '${phone}', '[1,2]', 'runner')`);
  }
  await db.exec(`insert into public.friends (club_id, member_id, friend_id)
    select m.club_id, m.id, f.id from public.members m, public.members f where m.member_no = 'A100' and f.member_no = 'A200'`);
  await db.exec(`insert into public.member_sessions (token_hash, club_id, member_id)
    select repeat('a', 64), club_id, id from public.members where member_no = 'A100'`);
});

describe('matches row-level security', () => {
  it('club A members see only club A matches', async () => {
    const rows = await as<{ club_id: string }>(clubA, 'select club_id from public.matches');
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.club_id === clubA)).toBe(true);
  });

  it('club B members cannot see club A matches', async () => {
    expect(await as(clubB, `select id from public.matches where club_id = '${clubA}'`)).toHaveLength(0);
  });

  it('anonymous phones see no matches and no clubs', async () => {
    expect(await as(null, 'select id from public.matches')).toHaveLength(0);
    expect(await as(null, 'select id from public.clubs')).toHaveLength(0);
  });

  it('phones cannot write matches, signed in or not', async () => {
    await expect(as(clubA, match(clubA))).rejects.toThrow(/row-level security/);
    await expect(as(null, match(clubA))).rejects.toThrow(/row-level security/);
    expect(await as(clubA, `update public.matches set winner = 'b' returning id`)).toHaveLength(0);
    expect(await as(clubA, 'delete from public.matches returning id')).toHaveLength(0);
  });

  it('rejects impossible results', async () => {
    await expect(db.exec(match(clubA).replace("'a', 'score'", "'c', 'score'"))).rejects.toThrow(/check/);
    await expect(db.exec(match(clubA).replace("'[0,1]'", "'[0,1,2]'"))).rejects.toThrow(/check/);
    await expect(db.exec(match(clubA).replace("'[0,1]'", `'"${'x'.repeat(21)}"'`))).rejects.toThrow(/check/);
  });
});

describe('members, sessions and friends row-level security', () => {
  const tables = ['members', 'member_sessions', 'friends'];

  it('no phone can read any member, session or friend, from its own club or another', async () => {
    for (const club of [clubA, clubB, null]) {
      for (const t of tables) expect(await as(club, `select * from public.${t}`), `${t} as ${club}`).toHaveLength(0);
    }
  });

  it('no phone can write them', async () => {
    await expect(as(clubA, `insert into public.members (club_id, member_no, phone, name, char)
      values ('${clubA}', 'A300', '+201000000009', '[0,0]', 'runner')`)).rejects.toThrow(/row-level security/);
    await expect(as(clubA, `insert into public.friends (club_id, member_id, friend_id)
      select club_id, id, id from public.members`)).resolves.toHaveLength(0); // sees no members to insert from
    for (const t of tables) expect(await as(clubA, `delete from public.${t} returning 1`), t).toHaveLength(0);
  });

  it('every row carries its club, and member numbers are unique per club only', async () => {
    const rows = (await db.query<{ n: number }>(
      `select count(*)::int n from public.members m join public.friends f on f.member_id = m.id where f.club_id <> m.club_id`)).rows;
    expect(rows[0].n).toBe(0);
    await expect(db.exec(`insert into public.members (club_id, member_no, phone, name, char)
      values ('${clubA}', 'A100', '+201000000005', '[0,0]', 'runner')`)).rejects.toThrow(/unique/);
    await db.exec('begin');
    await db.exec(`insert into public.members (club_id, member_no, phone, name, char)
      values ('${clubB}', 'A100', '+201000000006', '[0,0]', 'runner')`);
    await db.exec('rollback');
  });

  it('rejects bad member numbers, phones, names and self-friendship', async () => {
    const member = (no: string, phone: string, name: string) => `insert into public.members (club_id, member_no, phone, name, char)
      values ('${clubA}', '${no}', '${phone}', '${name}', 'runner')`;
    await expect(db.exec(member('a 1', '+201000000007', '[0,0]'))).rejects.toThrow(/check/);
    await expect(db.exec(member('A400', '0100', '[0,0]'))).rejects.toThrow(/check/);
    await expect(db.exec(member('A401', '+201000000008', '{}'))).rejects.toThrow(/check/);
    await expect(db.exec(`insert into public.friends (club_id, member_id, friend_id)
      select club_id, id, id from public.members where member_no = 'A100'`)).rejects.toThrow(/check/);
  });
});
