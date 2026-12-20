# Rozvrh scheduler and archive for Debian VM

This self-contained Compose app runs the scheduler and persistent archive API on the Debian VM. The existing Cloudflare Worker performs scheduled notification jobs because it owns the KV, email, and Web Push integrations. A Cloudflare Tunnel on the same Compose network securely publishes the archive API without router port forwarding or a HexOS Anywhere relay.

## Install

1. Generate a new key and set the same value as a Worker secret and a Pages secret. Never paste it into chat, source code, or a command argument.
2. Deploy the updated Worker and Pages code. Ensure `DEBUG_USER_IDS` contains only your Clerk account ID. After creating the tunnel, set Pages `HEXOS_ARCHIVE_URL` and `HEXOS_ARCHIVE_TRIGGER_TOKEN`; the latter must match the VM's `ARCHIVE_TRIGGER_TOKEN`.
3. Copy this entire updated `hexos` directory to the VM.
4. Copy `.env.example` to `.env`. Set `WORKER_URL`, `AUTOPRINT_KEY`, `SITE_URL` (the deployed Pages origin), a distinct random `ARCHIVE_TOKEN`, and a separate random `ARCHIVE_TRIGGER_TOKEN`. Generate each token with `sudo openssl rand -hex 32`; set the trigger token as the Pages secret `HEXOS_ARCHIVE_TRIGGER_TOKEN` too. Do not reuse `AUTOPRINT_KEY` or `ARCHIVE_TOKEN`. Keep `.env` private:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

5. To avoid duplicate scheduled e-mails, disable the Worker Cron Triggers by setting `crons = []` under `[triggers]` in the Worker config and redeploy.
6. In this directory, rebuild/restart the container with the updated files:

   ```sh
   sudo docker compose up -d --build --force-recreate
   ```

7. Check the service and its logs:

   ```sh
   sudo docker compose ps
   sudo docker compose logs -f
   ```

The Compose service listens on port `8787` on the Debian VM and stores data in the persistent `rozvrh-archive` volume. Confirm the VM's LAN IP is stable (a DHCP reservation is recommended) and that `http://<VM-IP>:8787/health` works from your LAN.

## Publish the VM archive through Cloudflare Tunnel

The app's existing hostname `rozvrh.moxvel.dev` stays unchanged. Use a separate hostname such as `archive.moxvel.dev` for the archive API:

1. In Cloudflare Zero Trust, create a remotely managed tunnel named `rozvrh-archive` and choose the Docker connector instructions. Copy the token from the displayed `docker run` command into a file named `.tunnel-token` in this directory on the Debian VM (do not run that command). Keep the token private and restrict the file:

   ```sh
   sudo chown 65532:65532 .tunnel-token
   sudo chmod 400 .tunnel-token
   ```

2. In the tunnel's **Routes** tab, add a **Published application** route for `archive.moxvel.dev` and set the service URL to `http://rozvrh-scheduler:8787`. Select `moxvel.dev` as the domain; it must be managed in this Cloudflare account. The Compose overlay puts `cloudflared` and the archive API on the same private Docker network.
3. Start the connector from this directory:

   ```sh
   sudo docker compose -f compose.yaml -f compose.tunnel.yaml up -d cloudflared
   sudo docker compose -f compose.yaml -f compose.tunnel.yaml logs -f cloudflared
   ```

4. Confirm `https://archive.moxvel.dev/health` returns `{"ok":true}`. Then set Pages `HEXOS_ARCHIVE_URL` to `https://archive.moxvel.dev` (no path) and redeploy Pages.

The VM scheduler continues to upload to its own archive using `ARCHIVE_LOCAL_URL=http://127.0.0.1:8787`; Pages reads go through the tunnel. No router port-forwarding is needed. The public API only reads archived data; uploads require the separate `ARCHIVE_TOKEN`, which never goes to Pages. The manual-backup trigger uses its own `ARCHIVE_TRIGGER_TOKEN`, shared only between the VM and the Pages Function secret, and is never sent to the browser. The tunnel token is mounted as a Compose secret and is not passed to the scheduler container.

See Cloudflare's [Docker connector instructions](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) and [Public Hostname routing guide](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing/).

JSON snapshots are limited to 12 MiB and individual assets to 20 MiB. Snapshot history is retained for 90 days; the latest timetable/list snapshots and archived assets remain in the persistent volume.

The VM takes a full snapshot on startup during the service window and every 30 minutes between 04:30 and 22:00 Europe/Prague. Each run refreshes public lists, all listed timetables and assets, and the current week's changes. Unchanged snapshots update the latest timestamp without adding duplicate history files. Pages uses these as last-known-good fallbacks for the main school when Bakaláři is unavailable. The browser's service worker can also retrieve archived icons and public assets. Change snapshots contain Bakaláři's source data, not manual editor overrides; the current overrides are applied when the authenticated API responds. Custom schools selected with `?s=` are not archived.

The scheduler runs only between 04:30 and 22:00 Europe/Prague. It sends a heartbeat every five minutes, runs the daily email/print/trial-expiry check during the 04:30–04:59 startup window (so 04:00 deliveries are sent when the VM starts at 04:30) and hourly from 05:00–08:00 on weekdays, sends push reminders every five minutes from 06:00–17:00 on weekdays, and collects statistics at 14:30 UTC on weekdays. Holiday and configured-send-time checks are still applied by the Worker.

These are job hours, not a physical power schedule. A Debian VM cannot turn a powered-off HexOS host back on, and HexOS's documented VM power controls are manual. To keep the machine quiet overnight, enable VM auto-start when the host boots, configure a motherboard RTC wake for 04:30, and use a supported host-side method for a safe shutdown at 22:00. RTC wake only powers the machine on; the shutdown mechanism and availability depend on the host hardware and HexOS version. Verify a complete shutdown and morning restart before relying on it. See the [HexOS VM power controls](https://docs.hexos.com/features/vms).

After deploying the app and Worker updates, sign in with the account in `DEBUG_USER_IDS` and open **Diagnostika serveru** in the sidebar (desktop) or **Více → Správa → Diagnostika serveru** (mobile). It shows the VM heartbeat, archive and changes API status, Worker bindings, Bakaláři status, and recent jobs; it also offers a protected manual full-archive backup, safe email tests for the active account/organization, a push test for the current device, a manual statistics refresh, and a maintenance notice that remains available from Pages KV while the VM is offline. It deliberately does not trigger a push blast or send a scheduled email to every account.

The full archive runs once at startup during service hours and then every 30 minutes until 22:00; other scheduled jobs also run only within 04:30–22:00. For immediate backups, use **Spustit úplnou zálohu** in **Diagnostika serveru**. The daily task respects each configured send hour; for immediate email testing use **Diagnostika serveru** or the app's **Poslat teď** controls. If the container fails, check `sudo docker compose logs -f`; the Worker Cron Triggers can be re-enabled while troubleshooting.
