# DockHosting server setup (TEJARTY STORE)

This is a deployment preparation guide for the Node.js API service only. It does not authorize deployment, production data migration, or paid upgrades.

## Service configuration

- Repository: `mazikamedo83-cmd/Awlad-Selim`
- Branch: `main`
- Runtime: Node.js 24 (the DockHosting build log supplied for this project used Node 24.24.0; confirm the selected runtime remains available on the plan).
- Package manager: Bun 1.4.5, matching `packageManager` and `bun.lock` in the repository.
- Build command: `bun install --frozen-lockfile --linker=hoisted && bun run build`.
- Start command: `node server/index.js` (equivalent to the repository's `npm start` script).
- Health-check path: `/api/health`
- Bind address: `0.0.0.0`; the application reads the platform-provided `PORT`.

## Required runtime environment

Set these in the hosting dashboard's private environment/secrets settings, never in Git:

- `NODE_ENV=production`
- Set exactly one database URL variable: `DATABASE_URL` or `PG_CONNECTION_STRING` (both are supported; use the private connection URL supplied by the attached PostgreSQL service).
- Set one strict-mode variable: `TEJARTY_REQUIRE_POSTGRES=true` or `AWLAD_REQUIRE_POSTGRES=true` (both are supported).
- `PGAPPNAME=TEJARTY STORE`
- `PG_POOL_MAX=5`
- `PG_SSL=true` only if required by the provider's PostgreSQL connection instructions; TLS certificate verification is enforced.
- `JWT_SECRET`: recommended as a stable, randomly generated secret of at least 32 characters, stored only in the private secrets panel. If omitted, the server creates `.jwt_secret` under `TEJARTY_DATA_DIR` (or the legacy data directory), so that directory must be persistent to keep sessions valid across restarts.
- `PORT` is injected by the platform; the server binds to `0.0.0.0` by default. Do not set a conflicting `API_PORT`.
- For server-side address geocoding, set `GOOGLE_MAPS_API_KEY` as a private server-restricted key. `VITE_GOOGLE_MAPS_API_KEY` is public in the client bundle and must be restricted to the required browser app origins/APIs; it is not used as a server-key fallback.
- `VITE_API_BASE_URL` and `VITE_GOOGLE_MAPS_API_KEY` are build-time values, not runtime server settings. Leave `VITE_API_BASE_URL` blank when the web UI and API share this Express origin; set it only when deliberately building a separate native/client bundle, using the public HTTPS API URL.

The platform must inject `PORT`. Do not hardcode a public port unless the platform explicitly requires it.

## Proxy and browser origins

- Set only one of `TRUST_PROXY` or `TRUSTED_PROXIES` to the documented numeric proxy-hop count (1–10). Leave both unset/blank until the proxy topology is confirmed. The legacy value `true` is treated as one hop; wildcard `*` is rejected.
- Set `ALLOWED_ORIGINS` only if a browser-based client origin must be explicitly allowed. Use exact HTTPS origins, comma-separated; do not use a wildcard with credentialed requests.
- The API already exposes `/api/health`; it does not reveal credentials or database contents.

## Optional first administrator bootstrap

If you choose environment-based first-admin creation, configure all of these together in the private environment/secrets panel:

- `ADMIN_INITIAL_USERNAME`
- `ADMIN_INITIAL_PASSWORD`
- `ADMIN_INITIAL_FULL_NAME` (optional; defaults to `المدير العام`)
- `BOOTSTRAP_ADMIN_SECRET` (a strong, unique secret)

The server attempts this only while the database has no users. Once an administrator exists, these variables do not replace or reset that account. Do not paste their values into chat, commit them, or include them in logs. If you prefer the first-run setup screen, leave all four unset.

## Persistent files and backups — deployment blocker until verified

Product, category, group, and marketing images are stored on the server filesystem under:

```
<TEJARTY_DATA_DIR>/media/
```

PostgreSQL safety snapshots are written under:

```
<TEJARTY_PG_BACKUPS_DIR>
```

Before deploying any service that accepts uploads or contains data worth retaining, verify that DockHosting provides a persistent disk/volume on the selected plan, and mount it. Then set:

- `TEJARTY_DATA_DIR` to a directory on that persistent volume.
- `TEJARTY_PG_BACKUPS_DIR` to a separate directory on the same persistent volume (or a separately backed-up persistent volume).

Do not point either path at an ephemeral application/container filesystem. Do not assume the free plan provides persistent storage. If it does not, keep this deployment as a disposable connectivity trial only; do not upload real customer, accounting, inventory, or product-media data.

## Database safeguards

- PostgreSQL is mandatory in production. Strict mode refuses startup if PostgreSQL is unavailable; there is no JSON fallback.
- Attach the PostgreSQL service using its private/internal connection URL where supported.
- Do not expose PostgreSQL's port publicly.
- Do not run a production migration or import real data as part of this preparation.
- Keep credentials out of repository files, logs, screenshots, and chat messages.

## Before first deployment

Confirm the actual DockHosting plan supports the required Node.js runtime, PostgreSQL attachment, environment variables, outbound database networking, health checks, and persistent storage. Confirm resource quotas and free-trial expiry. No deployment has been performed by this guide.
