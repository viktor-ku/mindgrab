# Rust backend

`mindgrab-backend` is an Axum service with WorkOS AuthKit login and Postgres
storage, built directly on `mindgrab-state`.

## Railway deployment

Railway builds two services from the `live` branch, both rooted at `/`, each with
healthcheck `/`:

- `mindgrab`: the root `Dockerfile`, the API at `api.mindgrab.app`.
- `web`: `webapp/Dockerfile`, the static app at `mindgrab.app`. Build variables:
  `VITE_BACKEND_URL=https://api.mindgrab.app`, and optionally `POSTHOG_CLI_API_KEY`
  to upload source maps to PostHog.

Both domains go through Cloudflare. Watch patterns deploy each service on its own
files plus `crates/`, `tooling/` and `Cargo.*`. A new custom domain verifies only
while its Cloudflare record is DNS-only.

The API must stay on a subdomain of `APP_URL`, because `SameSite=Lax` session
cookies only travel within one site. API variables: `APP_URL=https://mindgrab.app/`,
`WORKOS_REDIRECT_URI=https://api.mindgrab.app/api/auth/callback.php`, `HOST=::`,
`PORT=8080`, `DATABASE_URL`, the WorkOS credentials and `TOKEN_KEYS`.

The schema is created on startup. `GET /` answers Apache's "It works!" page: 200
when the database is reachable, 503 otherwise. The healthcheck path,
`WORKOS_REDIRECT_URI` and WorkOS's allowed redirects live outside the code; the
[deploy skill](../.agents/skills/deploy/SKILL.md) covers changing them.

## Local development

Run `mise run worktree:bootstrap`, `mise run db`, `mise run backend:dev` and
`mise run webapp:dev`, then open the `APP_URL` in `mise.local.toml`. Vite proxies
the API and sockets so cookies stay on one origin. Before removing a worktree, run
`mise run worktree:settle` to stop its servers and drop its database.

Each account's cloud storage is capped (`Quota` in `src/config.rs`): 500 maps, 2,000
project UUIDs (deleted ones stay reserved) and 1 GiB of snapshots. Going over
answers 422 `quota_exceeded`, or `id_quota_exceeded` for UUIDs, and stores nothing;
the webapp stops cloud saving and keeps saving locally.

## Authentication

### Local login

`mise run backend:dev` defaults to `MINDGRAB_AUTH_MODE=local`: no WorkOS needed.
**Sign in** creates **Boba Tee** (`boba.tee@mindgrab.test`); `POST
/api/startLogin.php?account=mochi` (or `taro`) signs in as **Mochi Bun** or **Taro
Pie** instead. Local login uses real sessions, cookies and permissions, but makes
no WorkOS calls. It requires a debug build, `MINDGRAB_ENV=development` and loopback
addresses. Agents follow
[mindgrab-local-signin](../.agents/skills/mindgrab-local-signin/SKILL.md).

### WorkOS AuthKit

Configure `.env` from `.env.example` and run
`MINDGRAB_AUTH_MODE=workos mise run backend:dev`. WorkOS must allow the exact
`WORKOS_REDIRECT_URI` and `APP_URL`.

Login uses one-use state and PKCE. The browser holds an opaque, hashed credential;
WorkOS tokens stay in Postgres, sealed. Each request validates the RS256 JWT
against WorkOS JWKS. Refreshes are serialized by a short lease on the session row.

Mutations and sockets require the app's Origin, and an account fence header
(`x-mindgrab-account`) stops a changed cookie from writing into the previous
account. Rate limiting belongs in Cloudflare, but document work is bounded: one
merge per core, two per account; others wait 3 seconds, then get 429 `busy`, which
the webapp retries.

### Token keys

`TOKEN_KEYS` lists `<id>:<key>` entries (32 random bytes in base64,
`openssl rand -base64 32`). The first seals; any opens. Keep it only on the Railway
service. WorkOS mode refuses to start without it.

Rotate in two deploys: add the new entry second, deploy, then move it first. Drop
the old entry after 30 days, when every session it sealed has refreshed or expired.

## API

All RPC endpoints use POST and are uncached:

| Endpoint | Behavior |
| --- | --- |
| `/api/getHealth.php` | Database reachability |
| `/api/startLogin.php`, `/api/logout.php` | Login and logout |
| `/api/getMe.php` | Current account |
| `/api/createProject.php` | Reserve `{projectId, schemaVersion: 1}` |
| `/api/listProjects.php` | The owner's projects with their `revision`, paginated |
| `/api/getProjectSnapshot.php` | `{projectId, revision?, since?}`: what the client lacks |
| `/api/getProjectState.php` | Read-only projection for inspection |
| `/api/mergeProject.php?projectId=<uuid>` | Merge a snapshot or changes; answers a receipt |
| `/api/commandProject.php` | Apply `{projectId, command}`; answers a receipt |
| `/api/deleteProject.php` | Delete the cloud snapshot |
| `/api/getShareLink.php`, `/api/listShareLinks.php` | The owner's share tokens |
| `/api/setShareLink.php` | Turn the view-only link on or off |
| `/api/getSharedProject.php` | With `{token}`, no session: the map without history |
| `/api/getSharedMaps.php` | With `{token}`: linked maps that are shared too |
| `/api/listPreferences.php` | The account's preferences |
| `/api/setPreferences.php` | `{set, clear}` in one transaction |

`GET /api/auth/callback.php` completes login. `GET /ws/project/<uuid>` and
`GET /ws/share/<token>` are read-only sockets that announce committed revisions via
Postgres NOTIFY. The viewer for shared maps is `/s/<token>`. Shared maps are served
from a history-free copy (`Project::share_snapshot`), built once per revision.

Uploads merge off the async executor and commit only if the revision is unchanged,
retrying three times before a 429. Receipts are
`{projectId, encoding: "loro-update", data: "", head, revision, durable: true}`.
Uploads are idempotent; errors are `{error: {code}}`.

`getProjectSnapshot` answers the first case that applies:

| Case | Answer |
| --- | --- |
| `revision` matches | `loro-update`, empty `data`: nothing changed |
| No cloud snapshot | `loro-snapshot`, empty `data` |
| The cloud holds `since` and the changes are smaller | `loro-update` with the changes |
| Otherwise | `loro-snapshot` with everything |

A revision must never name two contents of one project: clients skip maps whose
revision they hold. Revisions only grow and rows are never removed; keep it so in
any restore or hard-delete.

The webapp uploads a full snapshot only while the cloud has none, then only missing
changes. Changes on history the cloud lacks get 422 `missing_dependencies`, and the
webapp sends the full snapshot. A map whose `saveInCloud` is false gets 422
`cloud_disabled`. Preferences live in `mindgrab_loro.preferences`, at most 50,000
per account.

Bodies are read only after the session check. Limits: 1 GB for `mergeProject`,
2 MiB for `commandProject`, 512 KiB for `setPreferences`, 16 KiB otherwise (413
`payload_too_large`), with 10–60 second deadlines (408 `request_timeout`). All
`mergeProject` bodies together hold at most 256 MiB at once: a larger one gets 413,
one that finds no room 503 `busy`. Pool connections time out locks after 5 s and
statements after 15 s.

## Apache and PHP disguise

The backend passes as Apache and PHP, a joke built to production quality that
costs attackers time. Copy headers and pages from the `php:8.3.14-apache` and
`phpmyadmin:5.2` images. The disguise must never widen the attack surface: each
endpoint has exactly one URL, paths match exactly, and nothing from a request
reaches a page except a validated host name.

`src/disguise.rs` wraps every response in one of two voices:

- **PHP** for `.php` paths and directory indexes: `x-powered-by: PHP/8.3.14`, plus
  `session_start()`'s headers when a session cookie is present.
- **Apache** for everything else, with no PHP, CORS or cache headers.

Both send `server: Apache/2.4.62 (Debian)`, which Cloudflare replaces. Plain-text
errors are rewritten as PHP's uncaught exception or Apache's error pages, matching
Apache's status for each method; JSON errors pass through. Routes are written out
literally in `src/lib.rs` and `src/phpmyadmin.rs`, so every name stays greppable.
`/ingest.php?r=<path>` proxies a closed list of PostHog paths
(`upstream` in `src/analytics.rs`); add new ones there. The WebSocket routes are the
deliberate exception to `.php`. Cookies are `PHPSESSID` and `PHPLOGINID`.

### The webapp and Cloudflare

`webapp/Caddyfile` plays Apache serving `index.php` as a fallback, with matching
headers and error pages.

Two settings live only in Cloudflare's `mindgrab.app` zone; recreate them if it is
rebuilt:

- **A response header transform rule**, "Hide the host", removes `x-railway-edge`,
  `x-railway-request-id`, `x-hikari-trace`, `x-railway-cdn-edge` and
  `x-railway-fallback`.
- **URL normalization**: the *Cloudflare* type, with *Normalize incoming URLs* and
  *Normalize URLs to origin* both on. The backend relies on it to match paths
  exactly; never add normalization to the router.

### phpMyAdmin decoy

`/phpmyadmin/` on the API domain imitates the phpMyAdmin 5.2 login
(`src/phpmyadmin.rs`, `.html`, `.css`, `.ico`). Its stylesheet and icon are our own;
phpMyAdmin's are GPL, so never copy them in. Every login fails after a random
delay, with at most 1,024 attempts at once.

- **Credentials.** Nothing submitted is logged, stored or forwarded, and the form
  struct must not derive `Debug`.
- **XSS.** The page shares the API origin. The reflected username is escaped and
  truncated, and the page has no JavaScript; keep its CSP script-free.

## Verification

`mise run backend:test` runs against isolated local Postgres databases.
`mise run state:check` runs formatting and Clippy. `mise run state:interop` runs the
real app end to end.
