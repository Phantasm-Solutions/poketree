# Poketree

2D pixel-art club world for New Giza Sporting Club (NGSC), built with Phaser 3, Vite, TypeScript, and a Node + `ws` multiplayer server.

## Local Development

Install dependencies:

```bash
npm install
```

Run the game server and dev client in separate terminals:

```bash
npm run server   # Game server on http://0.0.0.0:8787 (auto-reloads on change)
npm run dev      # Vite dev client (connects to ws://localhost:8787 in dev mode)
```

## Scripts

- `npm run typecheck` — Typecheck client and `server/`
- `npm run lint` — Run ESLint
- `npm test` — Run Vitest test suite
- `npm run build` — Build production client into `dist/`
- `npm run server:build` — Bundle server into `dist-server/main.cjs`

## Project Layout

- `src/` — Phaser 3 client (`src/protocol.ts` shared with server)
- `server/` — Node + `ws` game server (`main.ts`, `world.ts`, `match.ts`)
- `deploy/` — Server setup script, systemd unit, Apache config, and sudoers rule
- `scripts/` — Server verification and load-test scripts (`world-check.mjs`, `match-check.mjs`, `load-test.mjs`)
- `supabase/` — Database migrations, seed data, and RLS tests
- `assets/` & `public/` — Map/sprite sources and packed runtime assets
- `docs/` — Project plan, stack notes, phase checklists, and deployment guide

## CI & Deployment

GitHub Actions (`.github/workflows/ci.yml`) runs on every push and pull request:

1. Runs `typecheck`, `lint`, `test`, `server:build`, and `build`.
2. On pushes to `main`, uploads the build artifacts and deploys `dist/` and `dist-server/main.cjs` to `poketree.phantasm.biz` (see `docs/deploy.md` for required secrets and server setup).
