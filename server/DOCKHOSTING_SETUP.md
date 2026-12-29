# DockHosting server setup (TEJARTY STORE)

This is a deployment preparation guide for the Node.js API service only. It does not authorize deployment, production data migration, or paid upgrades.

## Service configuration

- Repository: `mazikamedo83-cmd/Awlad-Selim`
- Branch: `main`
- Runtime: Node.js 22 LTS (confirm the platform-supported runtime before creating the service).
- Build command: `npm install` (use the platform's supported lockfile/package-manager workflow if it detects one).
- Start command: `npm start` (runs `node server/index.js`).
- Health-check path: `/api/health`
- Bind address: `0.0.0.0`; the application reads the platform-provided `PORT`.

## Required runtime environment

Set these in the hosting dashboard's private environment/secrets settings, never in Git:

- `NODE_ENV=production`
- `TEJARTY_REQUIRE_POSTGRES=true`
- `DATABASE_URL`: the private connection URL supplied by the attached PostgreSQL service.
- `PGAPPNAME=TEJARTY STORE`
- `PG_POOL_MAX=5`
- `HOST=0.0.0.0`

The platform must inject `PORT`. Do not hardcode a public port unless the platform explicitly requires it.

## Proxy and browser origins

- Set `TRUSTED_PROXIES` only to the proxy-hop count or trusted-proxy value documented by DockHosting for this service. Do not guess it.
- Set `ALLOWED_ORIGINS` only if a browser-based client origin must be explicitly allowed. Use exact HTTPS origins, comma-separated; do not use a wildcard with credentialed requests.
- The API already exposes `/api/health`; it does not reveal credentials or database contents.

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
