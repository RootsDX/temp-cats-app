# Deploying to Vercel

The PWA (`client/`) is served as static files; the Express API (`server/`) runs as the `server` service (entry `server/src/vercel.ts`, routed from `/api/*`).

## Steps
1. Create a hosted PostgreSQL database (Neon, Supabase, Vercel Postgres) and copy its connection string.
2. In Vercel: **Add New > Project**, import `RootsDX-Africa/temp-cats-app`. Keep the preset as *Services*; `vercel.json` defines the `client` and `server` services (the Dockerfile is ignored).
3. Add environment variables (Production):
   - `DATABASE_URL` – the PostgreSQL connection string (required)
   - `JWT_SECRET` – a long random string, e.g. `openssl rand -hex 48` (required)
   - `NODE_ENV=production`, `SEED=false` (or `SEED=true` once for demo data), `PUBLIC_URL` and `APP_URL` = your Vercel URL
   - Optional: see `.env.example` (S3 storage, SMTP, SSO, etc.)
4. Deploy. Check `https://<your-app>.vercel.app/api/ready`.

## Limits on Vercel
- No long-running process, so the timers in `server/src/server.ts` (alert scan, email/SMS outbox, webhooks, audit sealing, scheduled backups, Fusion sync) do not run. Trigger them with Vercel Cron or host the API with the `Dockerfile` instead.
- Without `S3_*` set, uploaded files are stored in the database; serverless request bodies are limited to about 4.5 MB.
- The in-memory PGlite database is not usable here; `DATABASE_URL` is mandatory.
