# Phase 3 · Play together: tennis — task list

Status: **approved** 2026-11-27. Game server host changed to DigitalOcean 2026-11-28.

Goal: players see each other on the map and play tennis with whoever is at the court.

Done when:

- [ ] Two phones on mobile data play a full match with no visible desync.
- [ ] A player who drops mid-match rejoins within 15 seconds, or the match ends cleanly.
- [ ] 30 players roam the map at once without lag.

## Game server: switched to DigitalOcean (2026-11-28)

At the user's request the server moved off Cloudflare to Phantasm's existing DigitalOcean droplet, where the
phantasm domain already lives. It is now one Node process (`server/main.ts`: `world.ts`, `match.ts`) with the same
messages, rules and rooms, deployed by CI over SSH to web101 behind Apache, at `poketree.phantasm.biz` (`docs/deploy.md`). No extra monthly cost.
All three check scripts pass against it: world 20/20, match 14/14, and the 30-bot load test (p50 2 ms, p95 5 ms,
max 21 ms; no drops). The Cloudflare notes below are kept as history.

### Original plan (Cloudflare)

**Cloudflare Workers with Durable Objects**, written in TypeScript in the same repo.

- **Rooms:**
  - One Durable Object is the shared world for the club: who is online, where they are, which character.
  - One Durable Object per tennis match: it runs the ball and the score at 20 ticks a second.
  - Phones connect over WebSockets.
- **Why:**
  - It is the only free option that runs a server-side game loop.
  - Supabase (already approved) has no long-running process.
  - The other common hosts (Fly.io, Render) either cost money or sleep when idle, which breaks a live match.
  - It's TypeScript, so the tennis rules are one file shared by the server and the phone.
- **Cost:** $0 on the Workers Free plan for the demo. The free plan allows about 100,000 requests a day, and every 20 WebSocket messages count as one. With 30 people online for an hour that's fine. Steady daily use by the club would need Workers Paid at **$5/month**, which I'll flag before it's needed.
- **What you need to do:** create a free Cloudflare account and add an API token as a GitHub secret, so CI can deploy the server. I'll walk you through it; I won't enter any keys myself.
- **Results:** the match room writes the result to Supabase `matches` with a server-only key (a Cloudflare secret, never in the repo or on the phone).

## Slices, in build order

| # | Slice | What ships |
|---|---|---|
| 3.1 | Server skeleton | Worker + world room, deployed by CI to a `*.workers.dev` URL; local dev with `wrangler dev`. The client connects and reconnects on drop. |
| 3.2 | Shared world | Everyone online appears on the map with their character, name and walk animation. Phones send their position when it changes (at most 5 times a second); others are smoothed between updates. Players are dropped when they leave or after 15 s of silence. |
| 3.3 | Names | No typing, because children use this: each player gets a generated name from two word lists, for example "Swift Falcon" / "الصقر السريع". There's a button to roll another. Names show above characters. |
| 3.4 | `matches` table | Migration: `club_id`, two player names and device ids, score, winner, start and end time. Row-level security: nothing is readable from phones yet, and the server writes with its own key. A test shows club A's rows can't be read as club B. |
| 3.5 | Pairing | Walking onto the tennis courts shows a "Play tennis" button. Pressing it joins a queue at the courts, and the first two waiting are paired into a match room. Leaving the courts or pressing again cancels. |
| 3.6 | Tennis | A separate screen: top-down court, one player at each end. Move by tap/drag or arrow keys, swing with a button or Space. The ball and score come only from the server, and phones send inputs only. First to 5 points. The rules are in a shared `src/tennis.ts`, tested on their own. |
| 3.7 | Drop and rejoin | Each phone keeps a device id. If a player drops, the match pauses for 15 s; reconnecting with the same id resumes it. Otherwise the opponent wins by forfeit and both return to the map. |
| 3.8 | Load and phone checks | A script runs 30 bot players roaming the map against the deployed server while a real phone plays. Then two real phones on mobile data play a full match. |

### Decided (delegated)

- **No `presence` table yet.** Who is online lives in the world room's memory. The plan's `presence` table belongs to Phase 4 (the on-site marker).
- **Device id:** a random id kept on the phone, like the character pick. It is not an account and holds no personal data.
- **No chat, no free-text names**, per the children rule.
- **Same speed for everyone.** Tennis movement and ball speed are fixed by the server.

## Art (3.6) — needs approval before generating

| Asset | Tool | Cost |
|---|---|---|
| Swing animation for all six characters, facing north and south (the two ends of the court): "swinging a tennis racket, forehand" | `animate_character`, v3, 8 frames | about 2 per character (1 per direction) = **12** |
| Racket in hand during the swing | drawn by PixelLab as part of the swing animation | — |
| Ball and its shadow | script-drawn on the palette (6 × 6 px) | free |
| Court for the match screen | the existing hard court sprite, scaled up 2× | free |

If the racket doesn't come out clearly, each redo is 1 generation per direction. PixelLab has about 9,000 generations left this cycle.

## Progress

- **3.1 built** (2026-11-27): `server/index.ts` (Worker + `World` room with hibernating websockets), `src/protocol.ts`, `src/net.ts` (reconnects after 1, 2, 4, 8, then every 10 s). Checked locally: two clients get the right online count, a closed client leaves the count, and the browser reconnects on its own after the server restarts. CI job `server` deploys once the Cloudflare secrets exist.
  - On Windows, a very long project path makes `wrangler dev` fail with `SQLITE_CANTOPEN`; pass `--persist-to <short folder>`.
- **3.2 built** (2026-11-27), without names (those are 3.3):
  - Protocol in `src/protocol.ts`. A phone sends `me` (character, position, facing, walking) when it changes, at most every 200 ms. The room answers with `welcome` (your id + everyone here), `player` (someone joined or moved) and `leave`.
  - The server checks every message (`parseClient`: known character and direction, coordinates 0–10,000, at most 200 characters) and rebuilds it, so nothing extra reaches other phones. State faster than every 100 ms is ignored.
  - Phones ping every 5 s; the room answers without waking up. A sweep every 5 s drops anyone silent for over 15 s, so a lost phone disappears within 15–20 s.
  - Other players ease toward each update, faster the further behind they are, and jump if more than 5 tiles off. They walk or idle in their own direction and sort by depth like the player.
  - Checked: `node scripts/world-check.mjs` (11 checks against `npm run server`, including the silence drop); a bot walking beside the player in the browser moved smoothly at 96 px/s; two browser tabs saw each other and the closed tab disappeared.
- **3.3 built** (2026-11-27):
  - A name is two word numbers (adjective, noun), 16 × 16 = 256 names. Each phone shows names in its own language: "Swift Falcon" / "الصقر السريع". All Arabic nouns are masculine, so the adjectives agree. The words are the `nameAdj_*` / `nameNoun_*` keys in `src/i18n/*.json`.
  - A name is made on first visit and kept on the device (`poketree.name`). The 🎲 button next to "Your name" in the character picker rolls another.
  - The server accepts only two whole numbers from 0 to 15, so no text a player types ever reaches another phone.
  - Names show above every character at zoom 1× and closer, and are hidden when zoomed out. They switch with the language.
  - Checked: unit tests for word counts, word order and number ranges; names on the map in English and Arabic; the picker in Arabic; a new name and character reaching another phone.
- **3.4 built** (2026-11-27): `supabase/migrations/20261127000000_matches.sql`.
  - `matches` stores each finished match: club, both names (word numbers) and device ids, score, winner, whether it ended by score or forfeit, start and end time. Checks reject impossible rows (unknown winner, a three-word name, ending before starting).
  - Row-level security: a signed-in member reads only their own club's matches (`current_club_id()` reads `club_id` from the sign-in token). Phones are anonymous until Phase 5, so nobody can read any match today. No phone can insert, update or delete; only the game server writes, with Supabase's service key.
  - `supabase/tests/rls.test.ts` runs the real migrations in an in-process Postgres (PGlite) with Supabase's roles stubbed, and checks that club A sees only A, club B cannot see A, anonymous phones see nothing, and phones cannot write. Loosening the policy to `using (true)` makes two of these tests fail, so they catch a leak.
  - Applied to the live project 2026-11-27 in the SQL editor. Checked there: RLS on, one policy (select, `authenticated` only), 13 columns, 0 rows. The project had been paused by Supabase's free plan, which pauses projects after a week without use; it was resumed with its data intact. Once the game server saves matches, regular use keeps it awake.
- **3.5 built** (2026-11-27), tested locally (the Cloudflare deploy is on hold, at the user's request):
  - At the tennis courts, while online, a "Play tennis" button shows at the bottom. Pressing it joins the queue ("Waiting for a player… tap to cancel"); pressing again cancels.
  - The world room pairs the two who have waited longest into a match with a new id. Whoever waited first is side a and serves first. Both phones are told the match id, their side and the opponent, and show "Match with <name>!". Opening the match itself is 3.6.
  - The server only queues players whose last position is inside the courts zone (`TENNIS_COURTS` in `src/protocol.ts`; a test keeps it equal to the map's zone). Walking off the courts, cancelling, disconnecting or going silent all leave the queue.
  - Checked: `scripts/world-check.mjs` now runs 20 checks, 9 of them on the queue (refused away from the courts, pairing, sides, opponent, waiting, walking off, cancelling, no pairing with a closed player). In the browser: the button appeared at the courts, the waiting text showed, a bot that queued was paired with the player and the toast showed, and the Arabic text and cancelling worked.
- **3.6 built** (2026-11-27), tested locally:
  - **Rules** (`src/tennis.ts`, 11 tests): top-down court (the hard-court sprite at 2x, 320 x 576). Each hit aims at a landing spot in the other half; meeting the ball off-centre angles it, and too far off lands out. A ball that bounces out is the hitter's point lost; one that bounces in and gets past the receiver is the hitter's point. Serves alternate; a server who waits 4 s serves anyway. The ball speeds up with each return. First to 5. No randomness, so the same inputs give the same match.
  - **Match room** (`server/match.ts`): the world room creates it when it pairs two players and gives each phone its own key; a wrong key is refused. It runs the rules 20 times a second and sends the whole match each tick; phones send only which way they push and when they swing (`parseMatchClient` checks both). If the second player doesn't arrive within 20 s the match is called off. A player who drops loses by forfeit (3.7 adds the 15 s rejoin). At the end it writes the result to `matches` with the server key; without the key (as now, locally) it only logs the row.
  - **Screen** (`src/tennisScene.ts`): the court fits the screen at a whole zoom step; you are always at the bottom (side b sees the court turned around). Move with arrows/WASD or by tapping/dragging where to go; swing with the round Swing button or Space. The top shows both names and the score and what is happening (your serve, point to…, who won); "Back to the club" returns to the map. All text in English and Arabic.
  - **Art**: swing animations from PixelLab for all six characters, facing south and north (`assets/pack_swings.py` → `public/sprites/swing_<id>.png`, preview `assets/swings-preview.png`). 13 generations: 12 as planned plus one redo of the tennis boy's north swing, where the racket appeared only in the last frames. The football teen's north swing drops its last frame, which turned sideways.
  - Checked: `scripts/match-check.mjs` (8 checks: pairing hand-over, wrong key, start message, 20 updates a second, a full match to 5, same score on both phones, room closes, forfeit). In the browser against a bot: the match screen opened from the map, serves and rallies played with swing animations on both sides, the end screen showed the winner, and Back returned to the map with "Play tennis" ready again.
  - Known: two flawless players could rally forever (bots do; people miss). On short screens the court shows at half size. Saving results to Supabase needs the service key as a Cloudflare secret, on hold with the deploy.
- **3.7 built** (2026-11-27), tested locally:
  - **Device id** (`src/device.ts`): a random id made on the phone and kept like the character pick; not an account, nothing personal. The phone sends it to the world room and the match room, and saved matches now carry it. The server accepts only plain random-looking ids (`validDevice`).
  - **Drop and rejoin**: when a player drops mid-match the room pauses it (the clock stands still) and tells the other phone, which shows "<name> lost connection. Waiting 15 s…" counting down. The dropped phone keeps retrying every second; it gets back in only with its own match key and the same device id. If it is not back in 15 s, the other player wins by forfeit and both can return to the map.
  - **Reload**: the match in progress is kept for the browser tab (`sessionStorage`), so reloading, or a phone reopening the tab, goes straight back into the match while the room still holds it. The room answers a plain request with whether the match is still on, so a finished match is never reopened.
  - Checked: `scripts/match-check.mjs` now runs 14 checks, adding: right key from another device refused; the status answer; a finished match can't be rejoined; a drop pauses with a countdown; the clock stands still; the same phone rejoins with the score kept; a player who stays away loses after 15 s (measured 15.1 s). In the browser: reloading mid-match returned to the same match (score kept); when the bot dropped the countdown showed, then "<name> left. You win!"; Back cleared the kept match; a stale kept match was not reopened.
  - Fixed on the way: the status answer needed a cross-origin header, or the browser couldn't read it and treated a finished match as possibly still on.
  - Known: if Cloudflare restarts a match room mid-match (rare), that match starts again from 0–0.
- **3.8 load test, local part** (2026-11-27). `node scripts/load-test.mjs [server] [bots] [seconds]`: 30 bots roam like phones (state 5 times a second while walking, standing still about half the time, pings every 5 s) while a probe pair times how long a move takes to reach another phone.
  - Against `npm run server` on this machine, 30 bots for 60 s: all connected in 0.4 s; no unexpected closes or errors; every probe move arrived; delay p50 3 ms, p95 97 ms, max 821 ms (one spike, with the server, 30 bots and the browser all on one PC). Bots sent 143 messages a second in total; the room sent out 4,310 a second.
  - Browser with all 31 others on screen: 37 fps, against 38 fps with nobody else online, so 30 players add no measurable drawing cost (about 38 fps is this embedded browser's own ceiling).
  - **Cost estimate from these numbers**: Cloudflare bills an incoming websocket message as 1/20 of a request (outgoing ones are free), so 30 people walking about make roughly 7 requests a second, about 26,000 an hour. The free plan's 100,000 Durable Object requests a day cover about 4 hours of 30 people moving constantly; quieter real use goes further. Workers Paid ($5/month) includes 1 million a month, then $0.15 per million. To check on the dashboard once deployed: whether the pings answered without waking the room count as requests.
  - **Still to do, needs the deploy**: the same test against the deployed server while a real phone plays, then two phones on mobile data playing a full match.

## Added after the demo: Navigate (2026-11-30, asked for by the owner, modelled on kodeclubs.com)

- A round mini-map at the bottom corner, labelled Navigate. Tapping it flies the camera out over the club, outlines
  every zone and puts a title on each. Tapping a title, or anywhere inside a zone, puts the character there and flies
  back in. The close button or Escape returns without moving.
- Where you land: the tile nearest the zone's title spot that is inside the zone, reachable on foot from the spawn,
  and not under a prop's picture. Tested for all 13 zones on the real map.
- Overview zoom: the whole club on a computer; on a phone, the club's full height, so you drag sideways for the rest.
  Titles were checked for overlap on both, in English and Arabic.
- Other players see a jump as a jump. Jumping away from the courts takes you out of the tennis queue, the same as
  walking away. Navigate is hidden during a match and while picking a character.
- Where zones overlap, the smallest one now names the spot, so the football pitch wins over the running track.

## Added after the demo: My account and People (2026-11-30, asked for by the owner)

Decided by the owner: accounts are the club membership number plus mobile number (no SMS check until Phase 5);
friends are added instantly and one-way; typed names stay, with a rude-word filter.

- **My account** (the round character button, top corner). As a guest: a sign-in form, membership number and mobile
  number. The first sign-in with a membership number makes the account and binds that mobile to it; a different
  mobile is refused, and guessing stops after 5 tries a minute per phone or 5 wrong mobiles per number in 10 minutes.
  The phone stays signed in with a random token (only its SHA-256 is stored). Signed in: name and character (change
  them here), membership number, mobile masked to its last 3 digits, member since, matches, wins and friends.
- **People** (the button with the online count). Friends: everyone you added, online first, with Remove. Online now:
  everyone else in the club right now, with Add friend for signed-in members; guests are marked and can't be added.
  Friends' names show in gold on the map.
- Other players only ever see a name and a character, never the numbers. Nothing in the new tables is readable from
  a phone (RLS on, no policies); only the game server writes them with its service key.
- Typed names: refused if rude (English and Egyptian Arabic, disguised spellings too); the player is told and keeps
  the old name. A fixed word list only catches the common words; see the shortcut note in `src/protocol.ts`.
- Database: `supabase/migrations/20261130000000_members_friends.sql` (members, member_sessions, friends; matches gain
  member ids and accept typed names, which they previously rejected). Applied to the live project on 2026-11-30.
- **Needs the server key to last.** Without `SUPABASE_SERVICE_KEY` in `/etc/poketree.env` the live server keeps
  accounts and friends in memory, and every deploy or restart forgets them.
- Checked: `scripts/social-check.mjs` (16 checks), RLS tests for the new tables, and in the browser at phone and
  computer sizes, in English and Arabic.

## Phase 3 done-criteria, where they stand

- [ ] Two phones on mobile data play a full match with no visible desync: needs the DigitalOcean deploy.
- [~] A dropped player rejoins within 15 s, or the match ends cleanly: shown locally (script and browser); to confirm on phones.
- [~] 30 players roam the map at once without lag: shown locally; to confirm against the deployed server.

## Not in Phase 3

Points/GR for matches (Phase 6), the on-site marker (Phase 4), sign-in (Phase 5). Matches are saved now so Phase 6 can count them.
