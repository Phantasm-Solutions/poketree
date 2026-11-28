# Deploying the game server (DigitalOcean, web101)

The game server is one Node process (`server/main.ts`, built to one file `dist-server/main.cjs` by
`npm run server:build`). It runs on Phantasm's droplet **web101** (157.230.117.212, Ubuntu 18.04, Apache, shared
with other sites) at **https://poketree.phantasm.biz**. CI copies each new build there and restarts it.

How it sits on web101, without touching the other sites:
- Node v24 from the Node project's build for older Linux (`unofficial-builds.nodejs.org`, `linux-x64-glibc-217`),
  in `/opt/node24`. Ubuntu 18.04's glibc 2.27 is too old for regular Node 18+ builds, and its Docker 19.03 too old
  for current Node images.
- `poketree.service` (systemd) runs `/opt/poketree/main.cjs` as user `poketree`, on 127.0.0.1:8787 only, capped at 200 MB.
- An Apache site (`deploy/apache-poketree.conf`) passes `poketree.phantasm.biz`, websockets included, to it; certbot adds HTTPS.
- The `deploy` user may restart this one service without a password (`deploy/sudoers-poketree`); that is all CI can do as root.

## One-time setup (done once, by someone with the deploy user's sudo password)

1. DNS (DigitalOcean → Networking → Domains → phantasm.biz): `A` record `poketree` → `157.230.117.212`.
2. On web101: `sudo bash ~/poketree-setup/setup-web101.sh` (the folder holds the four files from `deploy/`).
   Safe to run again; if DNS wasn't ready, run it again for the certificate.
3. Server-only Supabase key: `sudo nano /etc/poketree.env`, set `SUPABASE_SERVICE_KEY=<service_role key>`,
   then `sudo systemctl restart poketree`. Without it, match results are only logged.
4. GitHub (Phantasm-Solutions/poketree → Settings → Secrets and variables → Actions):
   - Secrets: `DEPLOY_HOST` = `157.230.117.212`, `DEPLOY_USER` = `deploy`, `DEPLOY_SSH_KEY` = the CI key's private
     half, `DEPLOY_KNOWN_HOSTS` = output of `ssh-keyscan 157.230.117.212`.
   - Variable: `SERVER_URL` = `wss://poketree.phantasm.biz`.

Then each push to `main` builds the server, copies it to `/opt/poketree` and restarts it, and rebuilds the game page
pointing at it. Check: `curl https://poketree.phantasm.biz/health` (players online, matches in progress).

## Notes

- Everything lives in memory: a restart (each deploy) ends matches in progress; phones reconnect to the world.
- Logs: `journalctl -u poketree`, and `/var/log/apache2/poketree-*.log`.
- `node scripts/load-test.mjs wss://poketree.phantasm.biz 30 60` runs the 30-player test against the live server.
- web101 runs Ubuntu 18.04, which no longer gets security updates; worth moving its sites to a newer droplet at some point.
