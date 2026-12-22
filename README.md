# WealthTrack Backend

![CI](https://github.com/gopichand-retail-apps/wealthtrack-backend/actions/workflows/ci.yml/badge.svg)

[Architecture guide](docs/architecture.md) — source map, workflows, contracts, data, security, and checks.

## Repository layout and deployment boundary

This independent repository owns WealthTrack's Node.js ESM API and authoritative SQLite state. The UI is the separate [wealthtrack-frontend](https://github.com/gopichand-retail-apps/wealthtrack-frontend) repository. Keep the current directory names, Git histories, origins, and independent builds.

The Vercel configuration belongs to the frontend only. This API has no verified Vercel deployment adapter. The local file database is not shared durable storage for stateless function instances. Do not deploy the local simulator as a public API or point it at real records.

Use Node **24.15.0**, npm, and the committed package-lock.json. From the full Retail Apps workspace, `./scripts/Start-Apps.ps1 -App WealthTrack` uses the correct built/native entry after setup. With the required sibling frontend available, install with `npm.cmd ci` and start with `npm.cmd start`; no API build is needed.

Health: http://127.0.0.1:5902/api/v1/health. Direct startup stores data under `data/wealthtrack.sqlite`; the workspace launcher can select a separate app-owned path. The [API contract](openapi.yaml) and [canonical architecture](docs/architecture.md) describe the existing routes and trust boundaries. The architecture guide is inside this repository.

The API reads its seed/content contract from the adjacent frontend at `../wealthtrack-frontend/public/wealthtrack-model.json`. Clone both repositories as siblings before starting it; this existing file dependency is not a network integration. Backend configuration is read from process environment variables; creating a .env file alone does not load it.

Known release gaps: No bank integration or self-service account management. Use synthetic CSVs only; bundled fallback/retry, CI hardening, persistence encryption at rest, and distributed deployment work remain out of scope for the local simulator.

The Node.js API owns WealthTrack's SQLite database, validation, household/session access control, finance queries, and transactional CSV import. It loads synthetic fixtures and validation configuration from the sibling frontend's strict `public/wealthtrack-model.json` content model. It does not connect to financial institutions.

## Run

Use Node.js 24.15.0 or newer. Set `WEALTHTRACK_DEMO_PASSPHRASE` before starting to seed the six synthetic demo profiles across Household A (`a-owner`, `a-planner`, `a-viewer`) and Household B (`b-owner`, `b-planner`, `b-viewer`). When unset, no profiles are seeded and `GET /api/v1/profiles` returns `[]` so the UI displays configuration instructions.

```sh
npm ci
WEALTHTRACK_DEMO_PASSPHRASE=replace-with-local-demo-passphrase npm start
```

The API binds to `127.0.0.1:5902`. By default it creates `data/wealthtrack.sqlite` under this package. Override the database location with `WEALTHTRACK_DB_PATH`; `:memory:` is intended for isolated tests. `PORT` overrides the listener port. `WEALTHTRACK_ALLOWED_ORIGINS` accepts a comma-separated list of explicit URL origins and replaces the model allowlist. `WEALTHTRACK_ALLOWED_HOSTS` extends the default `Host` allowlist (`127.0.0.1`, `localhost`, `[::1]`) with comma-separated hostnames (no wildcards or ports); unallowed `Host` headers receive `421 HOST_NOT_ALLOWED` with `Cache-Control: no-store`.

```sh
PORT=5902 WEALTHTRACK_DB_PATH=/tmp/wealthtrack-local.sqlite WEALTHTRACK_DEMO_PASSPHRASE=replace-with-local-demo-passphrase npm start
```

## API

The versioned base URL is `http://127.0.0.1:5902/api/v1`. See [`openapi.yaml`](openapi.yaml) for the HTTP contract.

- Public routes: `GET /health`, `GET /version`, `GET /profiles`, `POST /session`
- Authenticated routes (`Authorization: Bearer <token>`): `DELETE /session`, `GET /me`, `/accounts`, `/summary`, `/transactions`, `/budgets`, `/goals`, `/bills`, `GET /imports/template`
- `POST /imports/preview` (`owner`, `planner` only; `viewer` receives `403 FORBIDDEN`) validates a CSV without writes.
- `POST /imports` (`owner`, `planner` only; `viewer` receives `403 FORBIDDEN`) requires `Idempotency-Key` and commits a valid batch scoped to the signed-in household atomically. The same key within that household with the same content returns the earlier batch (`replayed: true`); the same key with different content returns `409 IDEMPOTENCY_KEY_REUSED` and writes nothing.

JSON success bodies use `{ "data": ... }`; errors use a stable code/message/requestId envelope. Request and trace IDs, safe route metadata, status, duration, and outcome are logged. CSV contents, transaction details, passphrases, and session tokens are not logged.

## Data and checks

Money is stored as integer cents with an explicit currency. CSV amounts are parsed from decimal text, not binary floating point. The sum of absolute transaction and opening-balance cents across the active household's existing ledger and incoming batch must stay within JavaScript's safe integer range; unsafe imports are rejected during preview and commit. The repository uses parameterized SQL, explicit transactions, and foreign/composite keys scoped by `household_id`.

### Upgrading from pre-WT-01 SQLite

Back up your live SQLite database before the first start on this branch. If a file needs a table rebuild, startup also writes and verifies `<name>.pre-wt01-<UTC timestamp>.sqlite` next to the source database before changing its schema. Startup logs the backup's filename. Keep the copy protected with the same filesystem access as the original database. In-memory and already-current databases skip the backup.

The upgrade assigns legacy rows to Household A, preserves integer-cent balances and transaction totals, and keeps old import batches replayable. If backup creation fails or a foreign key check finds a broken reference, startup aborts and preserves the original schema and rows. A verified backup created before a rejected migration remains available for inspection. To recover an earlier version, open the verified copy in an isolated location before replacing any active database.

```sh
npm run format:check
npm run lint
npm run check
npm test
npm run test:cov
npm audit
```

The coverage command enforces at least 90% statements, branches, functions, and
lines across backend source files. Tests use an isolated in-memory SQLite
database and exercise transaction rollback, household isolation, session expiry, and import idempotency.

The frontend Playwright configuration starts this API with `WEALTHTRACK_DB_PATH=:memory:` and reads `WEALTHTRACK_DEMO_PASSPHRASE` from the test environment. It leaves the local development database untouched.

## Security boundary

Every incoming request passes the `Host` allowlist check before routing. CORS permits configured browser `Origin` headers; authentication uses opaque 32-byte random bearer tokens generated on `POST /session` after verifying the profile's salted `scrypt` (`N=2^15, r=8, p=1`) passphrase hash. Only SHA-256 token digests are stored in memory (8-hour absolute TTL, 30-minute idle TTL; server restart signs everyone out). Failed sign-ins are throttled per `profileId` (5 failures per 60-second window returns `429 SIGN_IN_THROTTLED` with `Retry-After`). Keep synthetic data only and remain loopback-only without TLS termination in front of a production deployment. See the [security notes](docs/architecture.md#8-security-privacy-and-egress).
