-- Member accounts and friends, written only by the game server with its service key (which bypasses RLS).
-- A member signs in with their club membership number and mobile number; the first sign-in creates the account and
-- binds that mobile to it. There is no SMS check until Phase 5, so an account is only as private as those two numbers.
-- Nothing here is readable from phones: RLS is on with no policies.

create table public.members (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id),
  member_no text not null check (member_no ~ '^[A-Z0-9-]{2,20}$'),
  phone text not null check (phone ~ '^\+[0-9]{8,15}$'),
  -- the name and character last used, so friends see them while this member is offline
  name jsonb not null,
  char text not null,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  unique (club_id, member_no)
);

-- A phone stays signed in with a random token; only its SHA-256 is stored.
create table public.member_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  club_id uuid not null references public.clubs (id),
  member_id uuid not null references public.members (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- One-way: member_id added friend_id. Removing is deleting the row.
create table public.friends (
  club_id uuid not null references public.clubs (id),
  member_id uuid not null references public.members (id) on delete cascade,
  friend_id uuid not null references public.members (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (member_id, friend_id),
  check (member_id <> friend_id)
);

alter table public.members enable row level security;
alter table public.member_sessions enable row level security;
alter table public.friends enable row level security;

-- Matches: who played, when they were signed in; and names may now be typed text as well as two word numbers.
alter table public.matches
  add column player_a_member uuid references public.members (id),
  add column player_b_member uuid references public.members (id),
  drop constraint matches_player_a_name_check,
  drop constraint matches_player_b_name_check;
alter table public.matches
  alter column player_a_name type jsonb using to_jsonb(player_a_name),
  alter column player_b_name type jsonb using to_jsonb(player_b_name);

create function public.valid_player_name(n jsonb) returns boolean
language sql immutable
as $$ select (jsonb_typeof(n) = 'array' and jsonb_array_length(n) = 2)
          or (jsonb_typeof(n) = 'string' and length(n #>> '{}') between 1 and 20) $$;

alter table public.members add constraint members_name_check check (public.valid_player_name(name));
alter table public.matches
  add constraint matches_player_a_name_check check (public.valid_player_name(player_a_name)),
  add constraint matches_player_b_name_check check (public.valid_player_name(player_b_name));

create index matches_player_a_member on public.matches (player_a_member);
create index matches_player_b_member on public.matches (player_b_member);
