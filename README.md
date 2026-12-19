# Rozvrh scheduler and archive for Debian VM with HexOS Anywhere

This self-contained Compose app runs the scheduler and persistent archive API on the Debian VM. The existing Cloudflare Worker performs scheduled notification jobs because it owns the KV, email, and Web Push integrations. HexOS Anywhere publishes Apps, not VMs, so a small Caddy custom app on HexOS forwards its web portal to the VM's archive API.

## Install

1. The `AUTOPRINT_KEY` was exposed in a shared screenshot. Generate a new key and set the same value as a Worker secret and a Pages secret. Never paste it into chat, source code, or a command argument.
2. Deploy the updated Worker and Pages code. Ensure `DEBUG_USER_IDS` contains only your Clerk account ID. The archive URL can be added to Pages after the VM service is running.
3. Copy this entire updated `hexos` directory to the VM.
4. Copy `.env.example` to `.env`. Set `WORKER_URL`, `AUTOPRINT_KEY`, `SITE_URL` (the deployed Pages origin), and a distinct random `ARCHIVE_TOKEN`. For example, run `openssl rand -hex 32` on the VM and put its output in `.env`; do not reuse `AUTOPRINT_KEY`. A bare worker hostname is accepted and treated as HTTPS. Keep `.env` private:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

5. To avoid duplicate scheduled e-mails, disable the Worker Cron Triggers by setting `crons = []` under `[triggers]` in the Worker config and redeploy.
6. In this directory, rebuild/restart the container with the updated files:

   ```sh
   docker compose up -d --build --force-recreate
   ```

7. Check the service and its logs:

   ```sh
   docker compose ps
   docker compose logs -f
   ```

The Compose service listens on port `8787` on the Debian VM and stores data in the persistent `rozvrh-archive` volume. Confirm the VM's LAN IP is stable (a DHCP reservation is recommended) and that `http://<VM-IP>:8787/health` works from your LAN.

## Publish the VM archive through HexOS Anywhere

Anywhere gives URLs only to Apps with a web portal; it cannot publish the Debian VM directly. Add a lightweight Caddy App that forwards requests to the VM:

1. Copy [`Caddyfile.example`](./Caddyfile.example) into a file on a HexOS dataset that the Apps service can read (for example, through an SMB share). Change `192.168.1.13` to the VM's **IP Address** shown in HexOS (the example matches the screenshot); keep port `8787`.
2. In **Apps → Discover Apps → Custom App**, install the `caddy:2-alpine` image (if HexOS does not offer **Custom App**, open the TrueNAS UI from **Tools → TrueNAS** first). Mount that Caddyfile read-only at `/etc/caddy/Caddyfile`.
3. Configure the app's network port as **Publish** (not Expose), container port `8080`, host port `8788` (or another free port), protocol **HTTP**. Add a web portal using HTTP on container port `8080`. Do not enable Host Network.
4. After the Caddy app starts, open its **Anywhere** tab and enable it. Copy the HTTPS relay URL shown there, set it as the Pages variable `HEXOS_ARCHIVE_URL`, then redeploy Pages.

The VM scheduler continues to upload to its own archive using `ARCHIVE_LOCAL_URL=http://127.0.0.1:8787`; only Pages reads go through the Caddy relay URL. No router port-forwarding is needed. The public API only reads archived data; uploads require the separate `ARCHIVE_TOKEN`, which never goes to Pages. If the Caddy custom app has no **Anywhere** tab, verify that its web portal is configured and its port is published; Anywhere only lists apps whose web portals TrueNAS exposes.

See the official [HexOS Anywhere guide](https://docs.hexos.com/features/remote-access) and [TrueNAS Custom App guide](https://www.truenas.com/docs/scale/27/apps/installcustomappscreens/) for the current UI labels.

JSON snapshots are limited to 12 MiB and individual assets to 20 MiB. Snapshot history is retained for 90 days; the latest timetable/list snapshots and archived assets remain in the persistent volume.

The VM takes an initial snapshot on startup, refreshes public lists, timetables, and the listed icons/assets daily at 03:10 Europe/Prague, and refreshes changes during school hours. Pages uses these as last-known-good fallbacks for the main school when Bakaláři is unavailable. The browser's service worker can also retrieve archived icons and public assets. Change snapshots contain Bakaláři's source data, not manual editor overrides; the current overrides are applied when the authenticated API responds. Custom schools selected with `?s=` are not archived.

The scheduler also sends a heartbeat to the Worker every five minutes. It runs daily email/print/trial-expiry checks hourly from 03:00–08:00 Europe/Prague, push reminders every five minutes from 06:00–17:00 on weekdays, and statistics at 14:30 UTC on weekdays. Holiday and configured-send-time checks are still applied by the Worker.

After deploying the app and Worker updates, sign in with the account in `DEBUG_USER_IDS` and open **Diagnostika serveru** in the sidebar (desktop) or **Více → Správa → Diagnostika serveru** (mobile). It shows the VM heartbeat, archive and changes API status, Worker bindings, Bakaláři status, and recent jobs; it also offers safe email tests for the active account/organization, a push test for the current device, and a manual statistics refresh. It deliberately does not trigger a push blast or send a scheduled email to every account.

The first scheduled run occurs at the next matching time; the base archive also runs once at startup. The daily task respects each configured send hour; for immediate email testing use **Diagnostika serveru** or the app's **Poslat teď** controls. If the container fails, check `docker compose logs -f`; the Worker Cron Triggers can be re-enabled while troubleshooting.
