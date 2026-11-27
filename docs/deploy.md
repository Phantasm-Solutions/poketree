# Deploying the game server (DigitalOcean)

The game server is one Node process (`server/main.ts`, built to a single file `dist-server/main.cjs` by
`npm run server:build`). It runs on Phantasm's existing DigitalOcean droplet behind nginx, which adds TLS on a game
subdomain. CI copies each new build to the droplet and restarts it.

## One-time setup on the droplet

Run as an admin on the droplet. Replace `game.example.com` with the real subdomain.

1. **DNS**: in DigitalOcean → Networking → Domains, add an `A` record `game` pointing at the droplet's IP.
2. **Node 24**: `node --version` should print v22 or newer. If not, install Node 24 (NodeSource or nvm).
3. **Service user and folder**:
   ```sh
   useradd --system --no-create-home poketree
   mkdir -p /opt/poketree && chown deploy:deploy /opt/poketree   # "deploy" = the user CI logs in as
   ```
4. **Server key** (for saving match results; never in the repo): create `/etc/poketree.env`, mode 600, owner root:
   ```
   SUPABASE_SERVICE_KEY=<service_role key from Supabase → Project settings → API>
   ```
5. **Service**: copy `deploy/poketree.service` to `/etc/systemd/system/`, then `systemctl daemon-reload && systemctl enable poketree`.
   It starts once the first build has been copied in step 8.
6. **nginx**: copy `deploy/nginx-poketree.conf` to `/etc/nginx/sites-available/poketree`, set the server name,
   link it into `sites-enabled`, `nginx -t && systemctl reload nginx`, then `certbot --nginx -d game.example.com`.
7. **Deploy user**: a user CI can log in as with an SSH key made just for CI, allowed to restart only this service:
   ```
   # /etc/sudoers.d/poketree
   deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart poketree
   ```
8. **GitHub** (Phantasm-Solutions/poketree → Settings → Secrets and variables → Actions):
   - Secrets: `DEPLOY_HOST` (droplet IP or name), `DEPLOY_USER` (`deploy`), `DEPLOY_SSH_KEY` (the CI key's private half),
     `DEPLOY_KNOWN_HOSTS` (output of `ssh-keyscan <droplet>`).
   - Variable: `SERVER_URL` = `wss://game.example.com` (the game page connects there).

The next push to `main` builds, copies and restarts the server, and rebuilds the game page pointing at it.
Check it with `curl https://game.example.com/health` (players online and matches in progress).

## Notes

- Everything lives in memory: a restart (each deploy) ends matches in progress and phones reconnect to the world.
- `node scripts/load-test.mjs wss://game.example.com 30 60` runs the 30-player test against the live server.
