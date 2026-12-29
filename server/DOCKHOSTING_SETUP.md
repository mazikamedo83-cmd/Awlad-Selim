# DockHosting deployment preparation (TEJARTY STORE)

This document prepares the Node.js API deployment. It does **not** authorize creating a DockHosting app/database, deploying, upgrading a plan, importing production data, or changing production systems.

## Repository and application

- Repository: `mazikamedo83-cmd/Awlad-Selim`
- Branch: `main`
- Root package manager: Bun `1.4.5` (from `package.json`).
- Build command: `bun install --frozen-lockfile --linker=hoisted && bun run build`.
- Start command: `node server/index.js`.
- Health check: `/api/health`.
- The server reads the platform-provided `PORT` and binds to `0.0.0.0`.
- Confirm the Node.js runtime offered by the selected DockHosting project before deploying. The prior setup target was Node 24; do not assume it is available until the dashboard confirms it.
- Disable automatic deploy-on-push until the first controlled deployment is approved. DockHosting documents that connected branches can deploy automatically on every push.

## Free-plan limitations — not production suitable

DockHosting's currently published Free plan is a trial, not durable production hosting:

- 1 app + 1 managed database.
- 512 MB memory shared by the app and database.
- PostgreSQL database storage: 500 MB.
- The database is retained for 15 days, then paused for 3 days and deleted unless the account is upgraded.
- The app sleeps after one hour without visits and wakes on the next request.
- A free `.dockhosting.cloud` HTTPS address is included.
- Daily database backups are listed, but they do not override the 15-day database deletion policy.
- The published Pro plan is $9/month and includes always-on apps, 3 GB total memory, 6 databases, 5 GB persistent storage, and daily backups retained 7 days. Verify the checkout price, tax, renewal and current limits in the account before any purchase.

Sources checked 30 December 2026:
- https://dockhosting.dev/
- https://dockhosting.dev/free-postgresql-hosting
- https://docs.dockhosting.dev/docs/deploy/sleep
- https://dockhosting.dev/changelog

**Decision:** Free may be used only for a disposable connectivity/build trial with synthetic data. Do not place real customer, accounting, inventory, employee, or product-media data there. Do not treat its database backups as a durable recovery plan. Production requires a plan with durable database retention, persistent media storage, and independent tested backups.

## Required private runtime environment

Configure these only in DockHosting's private environment/secrets panel after an app is explicitly approved:

- `NODE_ENV=production`
- Exactly one private database URL: `DATABASE_URL` or `PG_CONNECTION_STRING` (prefer the private/internal URL generated when linking the managed PostgreSQL service).
- `TEJARTY_REQUIRE_POSTGRES=true` (or the supported legacy `AWLAD_REQUIRE_POSTGRES=true`).
- `PGAPPNAME=TEJARTY STORE`
- `PG_POOL_MAX=5`
- `PG_SSL=true` only if required by the provider's connection instructions; certificate verification must remain enabled.
- `JWT_SECRET`: stable, randomly generated secret of at least 32 characters. Store privately; never commit or paste into chat. If omitted, the app writes `.jwt_secret` under `TEJARTY_DATA_DIR` (or the legacy data directory), which must be durable across restarts.
- Let DockHosting inject `PORT`; do not hardcode a conflicting `API_PORT`.
- `GOOGLE_MAPS_API_KEY`: private server-restricted key, used for server-side geocoding.
- `VITE_GOOGLE_MAPS_API_KEY`: public browser key embedded in the client build; restrict by exact website origins and only the required browser APIs. Never reuse the server key.
- `VITE_API_BASE_URL`: build-time value. Leave blank for same-origin web hosting. For a separate Android/native build, set it to the public HTTPS API origin before building that client.
- `ALLOWED_ORIGINS`: only exact HTTPS browser origins when cross-origin browser access is required; no wildcard with credentials.
- Configure only one of `TRUST_PROXY` or `TRUSTED_PROXIES`, using the documented numeric proxy-hop count after confirming DockHosting's proxy topology. Otherwise leave both unset.

The platform's `DATABASE_URL` injection should be checked against the app's supported variable precedence before first start. Never expose PostgreSQL publicly.

## First administrator

Choose exactly one first-run path:

1. Leave all bootstrap variables unset and use the first-run setup screen; or
2. Set `ADMIN_INITIAL_USERNAME`, `ADMIN_INITIAL_PASSWORD`, `BOOTSTRAP_ADMIN_SECRET`, and optionally `ADMIN_INITIAL_FULL_NAME` together in private settings.

The bootstrap path only applies while the database has no users. It does not reset an existing administrator. Never commit or log these values.

## Durable filesystem requirements

The application stores uploaded product/category/group/marketing media under `<TEJARTY_DATA_DIR>/media/`. PostgreSQL safety snapshots are stored under `TEJARTY_PG_BACKUPS_DIR`.

Before production:
- Verify a persistent volume is available on the chosen plan and mount it.
- Set `TEJARTY_DATA_DIR` to that volume.
- Set `TEJARTY_PG_BACKUPS_DIR` to a durable backup location; preferably keep independent off-platform copies as well.
- Verify restore procedures, not just backup creation.
- Do not assume Free includes durable application-file storage.

## Google Maps key separation

- Server key: `GOOGLE_MAPS_API_KEY`, private, server-side only; restrict it to the required server APIs.
- Browser key: `VITE_GOOGLE_MAPS_API_KEY`, public by design; restrict it to the exact production web origin(s) and required browser APIs.
- Do not place either key in Git, screenshots, logs, chat, or Android source-controlled files.
- The server route intentionally does not fall back from the public browser key to the private server key.
- Enable only the APIs the implemented code actually calls, and set quotas/billing alerts in Google Cloud before enabling real usage.

## Deployment and data safety gates

Before any deployment, confirm in the DockHosting dashboard:
1. Account plan and current app/database quotas.
2. Node runtime availability and the detected build/start commands.
3. PostgreSQL version, private connection URL, storage limit, retention/deletion policy.
4. Persistent volume availability and backup/restore retention.
5. Memory budget for the combined Node app and database.
6. HTTPS domain, proxy topology, health-check configuration, and auto-deploy setting.

Do not create the app or database, deploy, upgrade, expose a database port, migrate/import production data, or change production records until the user explicitly approves that exact step. No deployment or production migration is performed by this guide.
