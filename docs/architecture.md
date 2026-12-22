# WealthTrack Backend Architecture

Maintained in this independent Git repository at **docs/architecture.md**. Updated **2026-12-06**. The guide covers the implemented stack, interfaces, data model, operational limits, and release requirements.

## Contents

1. [Scope, users, and repository boundary](#1-scope-users-and-repository-boundary)
2. [Context, containers, and trust boundaries](#2-context-containers-and-trust-boundaries)
3. [Source ownership and module map](#3-source-ownership-and-module-map)
4. [Screens, navigation, and lifecycle](#4-screens-navigation-and-lifecycle)
5. [Primary workflows and recovery](#5-primary-workflows-and-recovery)
6. [Domain, persistence, and data ownership](#6-domain-persistence-and-data-ownership)
7. [API and internal contracts](#7-api-and-internal-contracts)
8. [Security, privacy, and egress](#8-security-privacy-and-egress)
9. [Design, accessibility, and platform adapters](#9-design-accessibility-and-platform-adapters)
10. [Build, checks, and deployment](#10-build-checks-and-deployment)
11. [Architecture decisions and tradeoffs](#11-architecture-decisions-and-tradeoffs)
12. [Requirements traceability](#12-requirements-traceability)
13. [Dated verification and limitations](#13-dated-verification-and-limitations)
14. [Extension rules and companion repository](#14-extension-rules-and-companion-repository)

## 1. Scope, users, and repository boundary

Personal-finance exploration with synthetic household records.

Transactions, categories, budgets, goals, cash flow, recurring bills, and validated CSV import with preview.

This repository owns the Node.js ESM API and SQLite state. UI rendering belongs to the separate frontend. The service validates and executes the domain operations described below.

There are two independent Git roots for this application, each with its own README and architecture guide. A parent app/workspace folder is a checkout convenience. Use synthetic records; current local services remain on loopback.

The current implementation boundary is defined by the source map and contracts in this guide.

## 2. Context, containers, and trust boundaries

```mermaid
flowchart LR
  U["WealthTrack user"] --> F["React and Vite frontend - port 5901"]
  F -->|"API requests across an untrusted browser boundary"| A["Node.js ESM API - port 5902"]
  A --> D["SQLite - app-owned local persistence"]
  M["Validated public content model"] --> F
```

The API is the data authority, but only the identity/ownership controls actually implemented below can be relied on. CORS is not authentication.

### C4 system context

The actors are authenticated synthetic household members across two demo households (`household-a` and `household-b`) with profile roles `owner`, `planner`, and read-only `viewer`.

```mermaid
flowchart LR
  member([Synthetic household member])
  system[WealthTrack local finance workspace]
  member -->|Sign in with profile passphrase & review/import synthetic household data| system
```

No bank or external identity provider is connected.

### C4 container view

```mermaid
flowchart LR
  planner([Local demo planner])
  subgraph workstation[Local workstation and trust boundary]
    browser[React + Vite frontend<br/>127.0.0.1:5901]
    model[Strict wealthtrack-model.json]
    api[Node.js API<br/>127.0.0.1:5902]
    service[Finance services and repository]
    db[(API-owned SQLite)]
    preference[(Browser theme preference)]
    browser -->|GET static JSON| model
    browser -->|GET and POST JSON| api
    browser -->|Theme only| preference
    api --> service
    service --> db
    api -->|Loads validation and seed configuration| model
  end
  planner --> browser
```

The frontend and API are separate runnable applications. The browser validates the public model and API responses with Zod. The API validates requests again, owns all database writes, and uses parameterized SQLite statements. CORS permits the configured local UI origins; it is not authorization.

## 3. Source ownership and module map

| Owner/path                                                                                                                             | Responsibility                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [src/main.mjs](../src/main.mjs)<br>[src/server.mjs](../src/server.mjs)                                                                 | Process bootstrap, HTTP composition, and configuration                       |
| [src/http/allowed-hosts.mjs](../src/http/allowed-hosts.mjs)<br>[src/http/api-router.mjs](../src/http/api-router.mjs)                   | Host-header allowlist (`421`) and route/auth/role adapters                   |
| [Session routes](../src/http/session-routes.mjs), [finance routes](../src/http/finance-routes.mjs), [import routes](../src/http/import-routes.mjs) | Route tables and handlers grouped by domain, with access checks in the shared router |
| [src/identity.mjs](../src/identity.mjs)<br>[src/services/session.service.mjs](../src/services/session.service.mjs)                     | Salted `scrypt` passphrase hashing, 32-byte tokens, and SHA-256 session store |
| [src/services/sign-in-throttle.mjs](../src/services/sign-in-throttle.mjs)<br>[src/services/rate-limiter.mjs](../src/services/rate-limiter.mjs) | Bounded per-profile sign-in throttling (`429`) and IP rate limiting          |
| [src/import.service.mjs](../src/import.service.mjs)                                                                                    | Household-scoped CSV preview/commit state machine                            |
| [src/finance.repository.mjs](../src/finance.repository.mjs)<br>[src/repositories/](../src/repositories/)                               | Aggregate SQLite repositories, guarded `upgradeSchema`, and seed fixtures    |
| [src/model.schema.mjs](../src/model.schema.mjs)<br>[src/schema.sql](../src/schema.sql)                                                 | Validation/schema and migration authority                                    |
| [src/observability/logging.mjs](../src/observability/logging.mjs)                                                                      | Safe errors, origin handling, or request correlation as implemented          |
| [openapi.yaml](../openapi.yaml)                                                                                                        | Published request/response contract source                                   |
| [.github/workflows](../.github/workflows)                                                                                              | Configured CI; hosted outcomes require separate verification                 |
| [src/finance.repository.test.mjs](../src/finance.repository.test.mjs)<br>[src/import.service.test.mjs](../src/import.service.test.mjs) | Examples of existing colocated tests                                         |

The source map follows the existing framework directories and test placement.

## 4. Screens, navigation, and lifecycle

This repository has no rendered screens. It supports the frontend through the HTTP/domain contracts in sections 5–7. Its lifecycle entry, response/error mapping, session behavior where present, and storage ownership are listed in section 3. Startup health is http://127.0.0.1:5902/api/v1/health; that configured address is not evidence of a running service. Persistent state is owned by this backend; preserve existing database files during changes.

## 5. Primary workflows and recovery

### Primary user flows

The active roles are `owner`, `planner`, and `viewer` assigned to synthetic household profiles (`GET /profiles` returns public metadata; `POST /session` verifies passphrase with salted `scrypt` `N=2^15, r=8, p=1` and issues a 32-byte bearer token stored in memory only as SHA-256). No flow implies bank connectivity or financial advice.

#### 1. Authenticate and open the workspace

```mermaid
sequenceDiagram
  actor Member
  participant UI as Frontend
  participant Model as Public model
  participant API as Finance API
  participant DB as SQLite
  Member->>UI: Open local workspace
  UI->>Model: GET wealthtrack-model.json
  UI->>API: GET /profiles
  Member->>UI: Select profile and enter passphrase
  UI->>API: POST /session
  API->>DB: Read profile hash, verify scrypt, store SHA-256 token digest in memory
  API-->>UI: Bearer token + profile (8h abs / 30m idle)
  UI->>API: GET /me, /health, /summary, /accounts, /transactions, /budgets, /goals, /bills
  API->>DB: Query records filtered by session household_id
  DB-->>API: Household-scoped aggregates and rows
  API-->>UI: Validated data envelopes
  UI-->>Member: Render overview with signed-in identity
```

**Precondition:** both loopback services are running and `WEALTHTRACK_DEMO_PASSPHRASE` seeded demo profiles. **Success:** member signs in cleanly, views only their household's data, and `/me` matches session state. **Failure/recovery:** empty `/profiles` renders setup instructions; invalid passphrases throttle after 5 failures in 60s (`429 SIGN_IN_THROTTLED`); expired/invalid tokens return `401` so UI returns to sign-in. **Authorization/telemetry:** request IDs and route/status/duration are logged without passphrases, tokens, or payloads.

#### 2. Review cash flow

```mermaid
flowchart LR
  Planner -->|Select period| UI[Overview]
  UI -->|GET /summary?days=7,30,90| API[Finance API]
  API --> Repo[Aggregate integer cents]
  Repo --> DB[(SQLite transactions)]
  DB --> API
  API --> UI
  UI --> Planner[Daily series, totals, categories, accounts]
```

**Precondition:** overview data is available. **Success:** period totals and daily series render. **Failure/recovery:** an API error is surfaced and refresh/retry re-requests data. Periods are server-validated; requests are logged with a route template and duration.

#### 3. Search and filter transactions

```mermaid
flowchart LR
  Planner --> UI[Transactions view]
  UI -->|GET /transactions with days, search, category, accountId| API
  API -->|Validate and parameterize filters| Repo[Finance repository]
  Repo --> DB[(SQLite)]
  DB --> Repo
  Repo --> UI
  UI --> Planner[Filtered table or empty state]
```

**Precondition:** accounts and transaction data are loaded. **Success:** filters update the table within the signed-in household. **Failure/recovery:** invalid category or unknown/cross-household account returns `400`/`404`; clear or change filters and retry. `accountId` resets when switching households after sign-in.

#### 4. Download the CSV template

```mermaid
sequenceDiagram
  actor Planner
  participant UI as Import view
  participant API as Finance API
  Planner->>UI: Choose Download CSV template
  UI->>API: GET /imports/template
  API-->>UI: text/csv with model headers and examples
  UI-->>Planner: Download synthetic template
```

**Precondition:** API is reachable. **Success:** a template with the configured header and two synthetic examples downloads. **Failure/recovery:** the UI reports the request error; retry after restoring the service. No personal data is included in the template.

#### 5. Preview a CSV

```mermaid
flowchart LR
  Planner -->|Choose file| UI[Browser file input]
  UI -->|POST /imports/preview: csvText| API[Finance API]
  API --> Bounds[Enforce byte and row limits]
  Bounds --> Parse[Parse exact CSV header]
  Parse --> Validate[Validate each row and amount]
  Validate --> Preview[Valid rows, issues, integer-cent total]
  Preview --> UI
  UI -->|No database write| Planner
```

**Precondition:** a CSV uses the published template. **Success:** validated and invalid row counts, issues, and total are shown before saving. **Failure/recovery:** correct the row/header or choose another file; preview never commits partial rows. Logs contain only route/status metadata.

#### 6. Commit a valid import

```mermaid
sequenceDiagram
  actor Planner
  participant UI as Import view
  participant API as Finance API
  participant DB as SQLite
  Planner->>UI: Confirm a clean preview
  UI->>API: POST /imports with Idempotency-Key
  API->>API: Revalidate complete CSV and digest the normalized rows
  API->>DB: BEGIN IMMEDIATE
  API->>DB: Same key already stored? Compare digests
  API->>DB: Insert transactions, batch with digest, aggregate event
  API->>DB: COMMIT
  DB-->>API: Commit result
  API-->>UI: rowsAdded, totalNetCents, replayed (or 409 on a changed file)
  UI-->>Planner: Success and refreshed data
```

**Precondition:** preview has no invalid rows and at least one valid row. **Success:** all records and the batch commit atomically. **Failure/recovery:** invalid data is rejected without writes. Retrying the same key with the same content returns the one earlier batch (`replayed: true`). The same key with different content returns `409 IDEMPOTENCY_KEY_REUSED` and writes nothing; the earlier batch is unchanged. Content is the validated, normalized rows in file order (SHA-256 over date, description, category, account, amount in cents, currency), so spacing and line-ending changes still count as the same file. The digest is stored on the batch and never returned. A batch committed before digests existed has no digest, so a retry under its key replays without a comparison. No user/tenant key is accepted because authentication is not implemented.

#### 7. Review budgets

```mermaid
flowchart LR
  Planner --> UI[Budgets view]
  UI -->|GET /budgets| API
  API --> Repo[Aggregate current-month expenses by category]
  Repo --> DB[(SQLite transactions and budgets)]
  DB --> API
  API --> UI
  UI --> Planner[Spent, limit, remaining, threshold state]
```

**Precondition:** API is available. **Success:** current-month spending is compared with configured category limits. **Failure/recovery:** retry the read; budgets are read-only in this prototype. Aggregates use integer cents.

#### 8. Track savings goals

```mermaid
flowchart LR
  Planner --> UI[Goals view]
  UI -->|GET /goals| API
  API --> Repo[Read configured goal targets]
  Repo --> DB[(SQLite goals)]
  DB --> API
  API --> UI
  UI --> Planner[Saved amount, target, progress, date]
```

**Precondition:** seeded goals are present. **Success:** progress and target dates render. **Failure/recovery:** refresh after API recovery. Goal editing and identity-scoped access are not implemented.

#### 9. Review recurring commitments

```mermaid
sequenceDiagram
  actor Planner
  participant UI as Recurring view
  participant API as Finance API
  participant DB as SQLite
  Planner->>UI: Open recurring commitments
  UI->>API: GET /bills and GET /accounts
  API->>DB: Read due dates, amounts, and account labels
  DB-->>API: Synthetic commitments
  API-->>UI: Sorted bill and account data
  UI-->>Planner: Next due dates and amounts
```

**Precondition:** API is available. **Success:** synthetic bills are shown in due-date order with account labels. **Failure/recovery:** retry the read; no payment is scheduled or initiated.

#### 10. Recover from invalid import or API failure

```mermaid
flowchart TD
  Start[Preview input or request fails] --> Type{Failure type}
  Type -->|Invalid row| Show[Show localized row issue]
  Show --> Edit[Correct file or cancel]
  Edit --> Preview[Preview again; no partial write]
  Type -->|API unavailable| Error[Show safe error and retry]
  Error --> Restore[Restore local API]
  Restore --> Retry[Retry the read or preview]
  Preview --> Done[Continue only after valid response]
  Retry --> Done
```

**Precondition:** malformed CSV or an unavailable API. **Success:** corrected data is revalidated or the API request succeeds. **Failure/recovery:** the original transaction count remains unchanged after invalid import; a failed fetch retains a retry action. The service logs safe error codes and request IDs, not CSV rows.

## 6. Domain, persistence, and data ownership

The API owns the current persistence boundary. Keep database engines, schema/migration order, exact-money rules where applicable, and transaction invariants consistent with executable source.

### Data ownership

```mermaid
erDiagram
  HOUSEHOLDS ||--o{ PROFILES : has
  HOUSEHOLDS ||--o{ ACCOUNTS : owns
  HOUSEHOLDS ||--o{ CATEGORIES : defines
  HOUSEHOLDS ||--o{ TRANSACTIONS : contains
  HOUSEHOLDS ||--o{ BUDGETS : scopes
  HOUSEHOLDS ||--o{ GOALS : tracks
  HOUSEHOLDS ||--o{ RECURRING_BILLS : schedules
  HOUSEHOLDS ||--o{ IMPORT_BATCHES : isolates
  ACCOUNTS ||--o{ TRANSACTIONS : records
  CATEGORIES ||--o{ TRANSACTIONS : classifies
  HOUSEHOLDS {
    text id PK
    text name
  }
  PROFILES {
    text id PK
    text household_id FK
    text display_name
    text role
    text passphrase_hash
    integer scrypt_n
    integer scrypt_r
    integer scrypt_p
  }
  ACCOUNTS {
    text id PK
    text household_id FK
    text name
    text type
    text currency
    integer opening_balance_cents
  }
  CATEGORIES {
    text id PK
    text household_id PK
  }
  TRANSACTIONS {
    text id PK
    text household_id FK
    text occurred_at
    text category_id FK
    text account_id FK
    integer amount_cents
    text currency
    text source
  }
  IMPORT_BATCHES {
    text idempotency_key PK
    text household_id PK
    text imported_at
    integer rows_added
    integer total_net_cents
    text payload_digest "nullable"
  }
```

The API creates and owns `wealthtrack-backend/data/wealthtrack.sqlite` by default. `WEALTHTRACK_DB_PATH` can override the file path. Tests use an in-memory SQLite database. Seed records and all money values are synthetic and represented as integer cents with an explicit currency. CSV parsing uses exact decimal text-to-cents conversion; imports are rejected if the existing ledger plus incoming rows could exceed the safe-integer aggregate range. Display formatting never feeds calculations.

## 7. API and internal contracts

The repository contract is [openapi.yaml](../openapi.yaml). Keep public paths, status/error envelopes, headers, payload validation, and compatibility tied to that source.

### API and import contract

The versioned API is described in [OpenAPI](../openapi.yaml). Public routes are `GET /health`, `GET /version`, `GET /profiles`, and `POST /session`; authenticated routes (`Authorization: Bearer <token>`) are `DELETE /session`, `GET /me`, `/accounts`, `/summary`, `/transactions`, `/budgets`, `/goals`, `/bills`, `GET /imports/template`, `POST /imports/preview`, and `POST /imports`. Successful JSON responses use a `{ "data": ... }` envelope. Errors use `{ "error": { "code", "message", "requestId", "details?" } }`.

Every request first passes the `Host` allowlist check (`127.0.0.1`, `localhost`, `[::1]`, plus `WEALTHTRACK_ALLOWED_HOSTS`), rejecting mismatches with `421 HOST_NOT_ALLOWED` and `Cache-Control: no-store`. The API validates configured browser origins, request size, reporting periods, transaction filters, CSV header order, row count, date, amount precision/sign, currency, category, and household-owned account. Preview performs no writes. Commit requires an `Idempotency-Key` scoped by `(household_id, idempotency_key)`; SQLite inserts validated rows, the import batch, and a safe aggregate event in one transaction. Replays return the original batch without duplicate rows. Requests emit structured completion logs with request/trace IDs, route template, method, status, duration, and safe error code; payloads, passphrases, bearer tokens, and transaction details are not logged. `WEALTHTRACK_ALLOWED_ORIGINS` accepts a comma-separated list of explicit URL origins for isolated test environments; the content-model list is the default.

The frontend exports up to 500 transactions scoped to the signed-in household through the bounded API query.

### API and Authorization Matrix

Every household-scoped data route derives `householdId` and `role` exclusively from the in-memory `Authorization: Bearer <token>` session (`POST /session`), never from client query parameters or request bodies. CORS (`Origin` allowlist) and `Host` header validation execute ahead of routing.

| Route                                                                        | Role / Auth                                                              | Data ownership / action                                                                                                  | Expected failure                                                                                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Any request (pre-route)                                                      | `Host` header must match `WEALTHTRACK_ALLOWED_HOSTS`                     | Rejects unknown/duplicate/missing `Host` ahead of routing                                                                | `421 HOST_NOT_ALLOWED` with `Cache-Control: no-store`                                                                         |
| `GET /health`, `/version`, `/profiles`                                       | Public (`auth: false`); loopback + `Origin` / rate-limit checks          | Readiness, package SemVer, or public profile directory (`id`, `householdId`, `householdName`, `displayName`, `role`)     | `403 ORIGIN_NOT_ALLOWED`, `429 RATE_LIMITED`, or safe error                                                                   |
| `POST /session`                                                              | Public (`auth: false`); bounded JSON body & per-profile throttle         | Verifies salted `scrypt` (`N=2^15, r=8, p=1`) passphrase, returns 32-byte bearer token (SHA-256 stored in memory)       | `400 INVALID_SESSION_REQUEST`, `401 AUTH_FAILED`, `429 SIGN_IN_THROTTLED` with `Retry-After`                                  |
| `DELETE /session`, `GET /me`                                                 | Any authenticated role (`owner`, `planner`, `viewer`)                    | Revokes bearer session digest from memory or returns server-verified subject                                             | `401 UNAUTHORIZED`                                                                                                            |
| `GET /accounts`, `/summary`, `/transactions`, `/budgets`, `/goals`, `/bills` | Any authenticated role (`owner`, `planner`, `viewer`)                    | Server filters every query by `session.householdId`; unknown/other-household `accountId` returns `404 ACCOUNT_NOT_FOUND` | `401 UNAUTHORIZED`, `400 INVALID_PERIOD`/`INVALID_FILTER`/`INVALID_CATEGORY`, `404 ACCOUNT_NOT_FOUND`, `429 RATE_LIMITED`     |
| `GET /imports/template`                                                      | Any authenticated role (`owner`, `planner`, `viewer`)                    | Streams synthetic template matching model headers; no DB write                                                           | `401 UNAUTHORIZED`, `403 ORIGIN_NOT_ALLOWED`, `429 RATE_LIMITED`                                                              |
| `POST /imports/preview`                                                      | `owner` or `planner` only (`viewer` denied `403 FORBIDDEN`)              | Validates CSV against active `session.householdId` accounts without persistence                                          | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `400 INVALID_JSON`/`INVALID_CSV`, `413 PAYLOAD_TOO_LARGE`                                |
| `POST /imports`                                                              | `owner` or `planner` only (`viewer` denied `403 FORBIDDEN`)              | Atomic CSV commit scoped to `session.householdId` with composite `(household_id, idempotency_key)`                       | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `400 IDEMPOTENCY_KEY_REQUIRED`, `409 IDEMPOTENCY_KEY_REUSED`, `422` validation/overflow |

Unknown routes return `404 NOT_FOUND`. Caller-supplied `householdId`, `profileId`, or `role` on data/import requests is ignored.

## 8. Security, privacy, and egress

Implemented boundary: **Loopback HTTP API with `Host` allowlist (`421 HOST_NOT_ALLOWED`), salted `scrypt` passphrase verification (`N=2^15, r=8, p=1`), 32-byte in-memory bearer tokens (stored as SHA-256 digests with 8h absolute / 30m idle expiry), bounded per-profile sign-in throttling (`5` failures / 60s window), role checks (`owner`/`planner` vs read-only `viewer`), and database rows scoped by `household_id`. Remaining limits: no bank integration, no at-rest SQLite encryption, no self-service user/credential management, single-process memory sessions.**

### Authorization, observability, and limitations

Six seeded demo profiles (`owner`, `planner`, and `viewer` across `household-a` and `household-b`) exist only when `WEALTHTRACK_DEMO_PASSPHRASE` is set on startup; when unset, `GET /profiles` returns `[]` so empty databases remain unauthenticated-safe without hardcoded passwords. Sign-in uses uniform decoy verification on unknown profile IDs to avoid timing leaks. Operational logs include request ID, trace ID, route, method, status, duration, and safe error code — never passphrases, bearer tokens, raw headers, or transaction payloads. Keep private credentials out of public models, browser bundles, logs, URLs, and source archives. No external runtime network destination is configured.

## 9. Design, accessibility, and platform adapters

There is no visual rendering or native package in this API repository. Preserve safe errors and stable contracts so the frontend can present accessible recovery states. Hardware scanning, banking/payment rails, shipping providers, and native integrations remain limited to what the current source actually implements; simulator behavior is not device/provider integration.

## 10. Build, checks, and deployment

Configured npm scripts, from this repository with Node **24.15.0**; use `npm.cmd` in PowerShell:

| Command                    | Actual manifest definition                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm.cmd run dev`          | `node --watch src/main.mjs`                                                                                                                                                                  |
| `npm.cmd run start`        | `node src/main.mjs`                                                                                                                                                                          |
| `npm.cmd run test`         | `node --test`                                                                                                                                                                                |
| `npm.cmd run test:cov`     | `c8 --all --include="src/**/*.mjs" --exclude="src/**/*.test.mjs" --exclude="src/main.mjs" --check-coverage --lines 90 --branches 90 --functions 90 --statements 90 --reporter=text npm test` |
| `npm.cmd run check`        | `node --check src/main.mjs && node --check src/server.mjs`                                                                                                                                   |
| `npm.cmd run lint`         | `eslint src`                                                                                                                                                                                 |
| `npm.cmd run format:check` | `prettier --check "src/**/*.mjs" "eslint.config.mjs" ".github/workflows/*.yml" "openapi.yaml"`                                                                                               |

Install with `npm.cmd ci` and retain [package-lock.json](../package-lock.json). Registry access is required for a clean dependency installation. These commands describe the configured checks; execution results are listed in section 13.

The API remains loopback-only. Direct-start storage is `data/wealthtrack.sqlite` relative to this repository. The adjacent `../wealthtrack-frontend/public/wealthtrack-model.json` file is a required seed/content input; process environment variables are read, and a .env file is not loaded automatically.

CI configuration is listed in section 3. Run the configured checks before merging or releasing. Deployment requires separate verification of the selected hosting environment.

## 11. Architecture decisions and tradeoffs

### Implemented Design Patterns and Invariants

- The API is the only SQLite client. HTTP routing, request validation, finance
  services, and the repository are separate modules. The repository owns the
  schema in `wealthtrack-backend/src/schema.sql`, parameterized SQL, and
  transaction boundaries.
- The frontend and backend load the same strict
  `version/appId/locale/messages/data` envelope from
  `wealthtrack-frontend/public/wealthtrack-model.json`; both validate it with
  Zod. Architecture diagrams and planned hosting design exist only in this
  developer document, not in the model or product UI.
- All monetary values in the API, repository, CSV parser/exporter, and UI
  calculations are integer cents paired with an explicit currency. CSV decimal
  text is parsed exactly, not through binary floating-point conversion.
- CSV preview is read-only. Commit revalidates the entire file and atomically
  writes transaction rows, an import batch, and an aggregate activity event.
  `Idempotency-Key` makes a retry of the same committed batch replay-safe, and
  a stored content digest turns a reused key with different content into a 409
  instead of a silent replay. The comparison runs inside the write transaction,
  so two concurrent requests under one key cannot both commit.
- The repository calls `upgradeSchema` before applying `src/schema.sql`. The upgrade temporarily disables foreign key enforcement on its connection and takes a `BEGIN IMMEDIATE` write lock before inspecting tables. When a file needs a rebuild, a separate read-only connection uses `VACUUM INTO` to snapshot committed data while the lock prevents concurrent writes. Startup verifies the snapshot with `PRAGMA integrity_check`, publishes it next to the original file, and records only its filename. Memory and current-schema databases skip the backup.
- `src/repositories/migrations.mjs` moves legacy rows to Household A and recreates transaction indexes within the upgrade transaction. `PRAGMA foreign_key_check` runs before commit regardless of the original enforcement setting. A violation rolls back the rebuild and names the affected table in the startup error. Startup restores the connection's foreign key setting before applying the current schema and seeding.
- The browser persists only the non-sensitive theme preference. Bearer session tokens and import idempotency keys remain strictly in memory.

The two Git repositories remain separate. Each owns one maintained README and this repository-local architecture guide. Shared application behavior may be described here for contract context, but implementation changes belong to the owning source module.

## 12. Requirements traceability

| Capability                                | Acceptance                                                            | Owner/path                                                       | Current status                  | Evidence                                            | Risk                                                                           |
| ----------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------ |
| `WT-R1` Host allowlist                    | Invalid `Host` returns `421 HOST_NOT_ALLOWED` + `Cache-Control`       | `src/http/allowed-hosts.mjs`, `src/http/request-handler.mjs`     | Implemented and verified        | `allowed-hosts.test.mjs`, `server.test.mjs`         | Single loopback host boundary; configure `WEALTHTRACK_ALLOWED_HOSTS` if proxied |
| `WT-R2` Repository modularization         | Aggregate repositories under 300 lines with identical public exports  | `src/finance.repository.mjs`, `src/repositories/`                | Implemented and verified        | Full repository + service suite (unchanged contract) | Keep schema and migrations synchronized across modules                         |
| `WT-01` Household scope & session sign-in | Two synthetic households, `scrypt` verify, bearer TTL, role/401/403   | `src/identity.mjs`, `src/services/session.service.mjs`, migrations | Implemented and verified        | `household-auth.test.mjs`, `identity.test.mjs`, E2E | In-memory sessions sign out on restart; DB unencrypted at rest                 |
| Public deployment                         | Verified identity at scale, TLS, durability, and hosted behavior      | Existing deployment/API boundaries                               | Out of scope for local prototype | No hosted evidence                                  | Local checks do not establish production readiness                             |

## 13. Dated verification and limitations

Last documentation review: **2026-12-06**. Full backend check results and Playwright E2E runs (`VITE_IS_MOCK=true` and `VITE_IS_MOCK=false`) are tracked in `portfolio-modernization/apps/wealthtrack/STAGE-B-EVIDENCE.md`. Remaining out-of-scope items include at-rest SQLite encryption, distributed session storage, self-service profile creation, real bank integrations, manual WCAG review, and hosted deployment verification.

## 14. Extension rules and companion repository

Start with [README.md](../README.md) and this guide. The companion repository is [wealthtrack-frontend](https://github.com/gopichand-retail-apps/wealthtrack-frontend); clone the pair as siblings when using the existing local integration/model contract. This guide is inside the current repository and does not depend on a parent-folder architecture file to exist.

Update this guide when owned source, routes, persistence, identity, UI states, egress, or deployment behavior changes. Coordinate public contract changes with the companion repository and tests. Preserve existing data, run isolated checks with synthetic records, record failures, and review release and infrastructure changes before publication.

## Period totals

A 5,000-row list query truncated summary totals. Stream the complete household UTC interval in list order, accumulating cents by day and category and retaining six recent rows. Account balances and list limits remain independent.
