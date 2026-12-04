## Deployment (Railway)

- Railway project `8b285039-3bb1-4136-a31d-5fede17bc0e8` (mindgrab.app), environment
  `production`. It has two app services plus `Postgres`: `mindgrab` builds the
  repository-root `Dockerfile` and serves the API at `api.mindgrab.app`, with
  healthcheck `/`; `web` builds `webapp/Dockerfile` and serves the
  static webapp at `mindgrab.app` with Caddy. See `backend/README.md`.
- Keep the API on a subdomain of the app. Login cookies are `SameSite=Lax`, so an API
  on another site, including a `*.up.railway.app` domain, cannot hold a session.
- `main` is protected by a GitHub ruleset: changes land only through a pull request
  approved by CodeRabbit (its approval counts as the required review; CodeRabbit
  withdraws it when new commits arrive and approves again once it has reviewed
  them). Direct pushes and force-pushes to `main` are rejected.
  Repo admins can bypass only when merging a pull request; do that only when the
  user asks.
- Earn CodeRabbit's approval honestly. Read every comment it leaves and judge it:
  - Findings that block the approval (it requested changes): fix them. If you think
    one is wrong, reply with your reasoning and let CodeRabbit or the user decide.
  - Non-blocking suggestions and nitpicks: weigh each against the time and churn it
    costs. Apply the ones that clearly improve the code. Skip small or debatable
    ones, and reply with a one-line reason.
  - Never force an approval: do not resolve a blocking thread without addressing
    it, or change CodeRabbit's configuration to quiet it.
  - Do not send CodeRabbit commands (`@coderabbitai review`, `full review`,
    `approve`, `resume` and the like). It reviews pushes and approves on its own.
    If it seems stuck, tell the user instead.
- Railway deploys the `live` branch. `mise run golive <live-sha>` force-pushes `main`
  to `live`, so a commit that exists only on `live` is lost on the next golive. Put
  deploy and config changes on `main` first, through a pull request.
- Prefer the Railway CLI. It may be installed at `~/.railway/bin/railway` and missing
  from the agent shell's `PATH`; if so, prefix `PATH="$HOME/.railway/bin:$PATH"`. The
  user's login is account-level and can delete or disconnect services.
- The Bitwarden (bw) item `RAILWAY_TOKEN` is a project token. Send it as the
  `Project-Access-Token` header, not `Authorization: Bearer`. It can read and update
  variables and service settings, but it cannot disconnect or delete services.

## Webapp async code

- Use TanStack Query (`@tanstack/solid-query`) for anything async in the webapp:
  `createQuery`/`queryOptions` for reads, `createMutation` (or `executeMutation`
  from `webapp/src/query-client.ts` outside components) for writes, and
  `refetch`/`invalidateQueries` to reload.
- Do not hand-roll async state: no in-flight promise variables, "run again"
  flags, `disposed`/`AbortController` bookkeeping, loading/error signals, retry or
  backoff timers, or `visibilitychange`/`online` listeners for refetching. Query
  already dedupes and cancels overlapping fetches, exposes status and errors,
  retries, polls (`refetchInterval`) and refetches on focus and reconnect.
- Shared defaults live in `webapp/src/query-client.ts`; override them per query
  rather than working around them.

## Webapp presses

- Controls act when the mouse button goes down, not on release. Spread
  `press(handler)` from `webapp/src/press.ts` on buttons and other clickable
  elements instead of writing `onClick`. It keeps Enter, Space and touch taps
  working, and skips the click that follows a press.
- Biome rejects `onClick` in the webapp (`webapp/lint/press-not-click.grit`).
  Keep a release-only `onClick` only where a press starts something else, such as
  a drag or pan, and suppress the rule there with
  `// biome-ignore lint/plugin: <why>`.
- Like a click, a press moves focus off whatever had it before the action runs,
  and onto the control after, unless the action took focus itself (into a menu,
  back to the map).

## Running tests

- The full end-to-end suite (`mise run e2e:test`, or `mise run check`, which
  includes it) takes about 25 minutes. Run it rarely, as an occasional check on
  the whole app or when the user asks, never before each commit, push or deploy.
- While working, run at most the one test that covers the change
  (`bun --bun test ./file.browser.ts -t "<name>"`) and the quick checks
  (`bun --bun run check` in `webapp` and `e2e`, `cargo clippy`).
