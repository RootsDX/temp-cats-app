# CATS deployment guide

## What you get
`Dockerfile` (one image: API + web app), `docker-compose.yml` (Postgres 16 + CATS, optional Caddy for HTTPS), `deploy/Caddyfile`, `.github/workflows/ci.yml` (type-check, tests, build, dependency audit, image build), `scripts/load-test.mjs`, `scripts/security-check.mjs`.

## First deployment (single server)
1. Install Docker. Copy `.env.example` to `.env` and set: `JWT_SECRET` (long random string), `POSTGRES_PASSWORD`, `PUBLIC_URL` (https address people will use), `CORS_ORIGIN` (same address), `SMTP_URL` and `MAIL_FROM`, `METRICS_TOKEN`. Optional: `S3_*`, `OIDC_*`, `CLAMD_HOST`, `IMPORT_*`.
2. Edit `deploy/Caddyfile` with your host name, then `docker compose --profile tls up -d --build`.
3. The first start creates the schema. With `SEED=true` it loads the **demo data and demo accounts (password Cats@2026!)**: use that only for a demonstration. For a real go-live, load your org structure and users through the bulk import (see DATA_MIGRATION.md), and keep `SEED=false`. In production mode the demo data is never loaded unless `SEED=true` is set explicitly.
4. Run `node scripts/security-check.mjs https://your-host`. Every line must pass; the demo-password line fails while demo accounts exist.

## Monitoring
- Liveness `GET /api/health`; readiness `GET /api/ready` (checks the database). The container health check uses readiness.
- Metrics `GET /api/metrics` with header `Authorization: Bearer <METRICS_TOKEN>` (Prometheus text format): request counts and latency histogram, open alerts, failed notifications, pending webhooks, sync problems. Returns 404 when no token is set.
- Suggested alerts: `cats_up == 0` for 2 min; 5xx rate above 2% for 5 min; p95 latency above target for 10 min; `cats_failed_notifications > 0` for 30 min; `cats_sync_problems` rising.
- In the app: Admin > Platform shows health checks, last scan time, sync backlog and file storage.

## Backups and recovery
- Daily: Postgres dump (`pg_dump`) of the `cats` database, kept off the server, encrypted. Also the in-app backup (Admin > Platform) before upgrades. If `S3_*` is used, back up the bucket too and enable versioning.
- Recovery drill (do this once before go-live): start an empty stack, restore with `npm run restore -w server -- <backup file>` (or `psql` from the dump), sign in, open an asset with its evidence file.
- Targets to agree with Heirs: RPO (how much data you can lose) and RTO (how long you can be down). A daily dump gives an RPO of 24 hours; shorten it with more frequent dumps or Postgres WAL archiving.

## Upgrades
Take a backup, `git pull` (or deploy the new zip), `docker compose up -d --build`. The schema upgrades itself on start. Roll back by redeploying the previous image and restoring the backup if a schema change was involved.

## Running behind your own proxy
Set `TRUST_PROXY=true` so rate limiting and audit entries see real client addresses. Allow request bodies of at least 12 MB. Do not cache `/sw.js` or `/index.html`.

## Scaling notes
One instance comfortably serves pilot volumes (see the load test). The background jobs (hourly scan, outbox, webhooks, folder import) run inside the app process, so run **one** app instance until jobs are moved to a separate worker; scale the database first.
