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
  values ('${club}', '{0,1}', '{2,3}', 'dev-a', 'dev-b', 5, 3, 'a', 'score', now() - interval '5 minutes')`;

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
    await expect(db.exec(match(clubA).replace("'{0,1}'", "'{0,1,2}'"))).rejects.toThrow(/check/);
  });
});
