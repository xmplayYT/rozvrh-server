# Rozvrh scheduler for HexOS / Debian

This self-contained Compose app runs the schedule on the VM. The existing Cloudflare Worker performs each job because it owns the KV, email, and Web Push integrations. No ports are exposed.

## Install

1. Deploy the updated Worker code containing `POST /schedule` from the project (`cd worker && npx wrangler deploy`). You can verify e-mail delivery with the app's **Upozornění na změny → Poslat teď** button.
2. Copy this entire `hexos` directory to the VM.
3. Copy `.env.example` to `.env`. Set `WORKER_URL` to the deployed Worker URL and `AUTOPRINT_KEY` to the same secret configured on that Worker. Keep `.env` private:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

4. To avoid duplicate scheduled e-mails, disable the Worker Cron Triggers by setting `crons = []` under `[triggers]` in the Worker config and redeploy (`cd worker && npx wrangler deploy`).
5. In this directory, start the container:

   ```sh
   docker compose up -d --build
   ```

6. Check the service and its logs:

   ```sh
   docker compose ps
   docker compose logs -f
   ```

The scheduler runs daily email/print/trial-expiry checks hourly from 03:00–08:00 Europe/Prague, push reminders every five minutes from 06:00–17:00 on weekdays, and statistics at 14:30 UTC on weekdays. Holiday and configured-send-time checks are still applied by the Worker.

The first scheduled run occurs at the next matching time. The daily task respects each configured send hour; for immediate email testing use **Poslat teď** in the app rather than triggering the scheduled job manually. If the container fails, check `docker compose logs -f`; the Worker Cron Triggers can be re-enabled while troubleshooting.
