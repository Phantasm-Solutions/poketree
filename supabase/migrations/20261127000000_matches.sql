-- Phase 3: finished tennis matches, written by the game server with its service key (which bypasses RLS).
-- Players are anonymous: a generated name (two word numbers, see src/protocol.ts) and a random device id.

-- The club of the signed-in member. Sign-in arrives in Phase 5; until then no token carries a club, so this is null.
create or replace function public.current_club_id() returns uuid
language sql stable
as $$ select nullif(auth.jwt() ->> 'club_id', '')::uuid $$;

create table public.matches (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id),
  sport text not null default 'tennis' check (sport in ('tennis')),
  player_a_name smallint[] not null check (cardinality(player_a_name) = 2),
  player_b_name smallint[] not null check (cardinality(player_b_name) = 2),
  player_a_device text not null check (length(player_a_device) between 1 and 64),
  player_b_device text not null check (length(player_b_device) between 1 and 64),
  score_a smallint not null check (score_a >= 0),
  score_b smallint not null check (score_b >= 0),
  winner text not null check (winner in ('a', 'b')),
  ended_by text not null check (ended_by in ('score', 'forfeit')),
  started_at timestamptz not null,
  ended_at timestamptz not null default now(),
  check (ended_at >= started_at)
);

create index matches_club_ended on public.matches (club_id, ended_at desc);

alter table public.matches enable row level security;

-- Members read only their own club's matches. Phones are anonymous until Phase 5, so today nobody can read any.
create policy "members read own club matches" on public.matches
  for select to authenticated
  using (club_id = public.current_club_id());
-- No insert/update/delete policies: only the server (service key) writes.
