# Rozvrh scheduler for HexOS / Debian

This self-contained Compose app runs the schedule on the VM. The existing Cloudflare Worker performs each job because it owns the KV, email, and Web Push integrations. No ports are exposed.

## Install

1. The key was exposed in a shared screenshot. Generate a new `AUTOPRINT_KEY` and set that same value as a Worker secret (`cd worker && npx wrangler secret put AUTOPRINT_KEY`) and a Pages secret (`npx wrangler pages secret put AUTOPRINT_KEY --project-name zaghorice-rozvrh`). Never paste the value into chat, source code, or a command argument.
2. Deploy the updated Worker code (`cd worker && npx wrangler deploy`) and redeploy Pages so the new secret and debug API are active (`npx wrangler pages deploy . --project-name zaghorice-rozvrh`). Ensure `DEBUG_USER_IDS` contains only your Clerk account ID.
3. Copy this entire updated `hexos` directory to the VM.
4. Copy `.env.example` to `.env`. Set `WORKER_URL` to the deployed Worker URL and `AUTOPRINT_KEY` to the new secret. A bare worker hostname is accepted and treated as HTTPS. Keep `.env` private:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

5. To avoid duplicate scheduled e-mails, disable the Worker Cron Triggers by setting `crons = []` under `[triggers]` in the Worker config and redeploy (`cd worker && npx wrangler deploy`).
6. In this directory, rebuild/restart the container with the updated files:

   ```sh
   docker compose up -d --build --force-recreate
   ```

7. Check the service and its logs:

   ```sh
   docker compose ps
   docker compose logs -f
   ```

The scheduler sends a heartbeat to the Worker every five minutes. It runs daily email/print/trial-expiry checks hourly from 03:00–08:00 Europe/Prague, push reminders every five minutes from 06:00–17:00 on weekdays, and statistics at 14:30 UTC on weekdays. Holiday and configured-send-time checks are still applied by the Worker.

After deploying the app and Worker updates, sign in with the account in `DEBUG_USER_IDS` and open **Diagnostika serveru** in the sidebar (desktop) or **Více → Správa → Diagnostika serveru** (mobile). It shows the VM heartbeat, Worker bindings, Bakaláři status, and recent jobs; it also offers safe email tests for the active account/organization, a push test for the current device, and a manual statistics refresh. It deliberately does not trigger a push blast or send a scheduled email to every account.

The first scheduled run occurs at the next matching time. The daily task respects each configured send hour; for immediate email testing use **Diagnostika serveru** or the app's **Poslat teď** controls. If the container fails, check `docker compose logs -f`; the Worker Cron Triggers can be re-enabled while troubleshooting.
