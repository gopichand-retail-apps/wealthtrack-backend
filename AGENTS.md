# WealthTrack Backend

Read [README.md](README.md), [docs/architecture.md](docs/architecture.md), and [openapi.yaml](openapi.yaml) for stack, security boundary, routes, and database contracts.

- **Stack & data**: Node.js 24.15.0 ESM API over local SQLite (`data/wealthtrack.sqlite`; override via `WEALTHTRACK_DB_PATH`). Keep all money values in integer cents with explicit currency and parse CSV amounts from decimal text.
- **Sibling contract**: Reads seed and validation settings from `../wealthtrack-frontend/public/wealthtrack-model.json` via `src/model.schema.mjs`; keep schema changes synchronized with `wealthtrack-frontend`.
- **Auth & isolation**: Enforce `WEALTHTRACK_ALLOWED_HOSTS`, CORS origins, in-memory SHA-256 bearer sessions (`POST /session`), `household_id` query filtering, and `owner`/`planner` vs `viewer` checks. Demo profiles seed only when `WEALTHTRACK_DEMO_PASSPHRASE` is set.
- **Checks**: Run `npm run format:check`, `npm run lint`, `npm run check`, `npm test`, and `npm run test:cov` (use `npm.cmd` in PowerShell). Never commit secrets or local SQLite database files.
