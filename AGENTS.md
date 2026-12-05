## Deployment (Railway)

- Project `8b285039-3bb1-4136-a31d-5fede17bc0e8`, environment `production`: `mindgrab`
  (root `Dockerfile`, API at `api.mindgrab.app`, healthcheck `/`), `web`
  (`webapp/Dockerfile`, Caddy at `mindgrab.app`) and `Postgres`. See `backend/README.md`.
- Keep the API on a subdomain of the app: `SameSite=Lax` session cookies fail on
  another site, `*.up.railway.app` included.
- `main` takes changes only through pull requests approved by CodeRabbit. Bypass
  on merge only when the user asks.
- Earn CodeRabbit's approval honestly; read every comment:
  - Blocking findings: fix them, or reply with your reasoning and let it or the user decide.
  - Nitpicks: apply clear improvements; skip the rest with a one-line reason.
  - Never resolve a blocking thread unaddressed or reconfigure it to quiet it.
  - Never send it commands (`@coderabbitai review` and the like). If stuck, tell the user.
- Railway deploys `live`. `mise run golive <live-sha>` force-pushes `main` to `live`,
  so land deploy and config changes on `main` first.
- Prefer the Railway CLI (maybe needs `PATH="$HOME/.railway/bin:$PATH"`). The user's
  login can delete services.
- Bitwarden item `RAILWAY_TOKEN` is a project token: send it as `Project-Access-Token`.
  It edits variables and settings but cannot delete services.

## Webapp async code

- Use TanStack Query (`@tanstack/solid-query`): `createQuery`/`queryOptions` to read,
  `createMutation` (or `executeMutation` from `webapp/src/query-client.ts` outside
  components) to write, `refetch`/`invalidateQueries` to reload.
- Never hand-roll in-flight promises, rerun flags, abort bookkeeping, loading/error
  signals, retry timers or refetch listeners. Override the defaults in
  `webapp/src/query-client.ts` per query.

## Webapp presses

- Controls act on mouse down. Spread `press(handler)` from `webapp/src/press.ts`
  instead of `onClick`; it keeps keyboard and touch working.
- Biome rejects `onClick` (`webapp/lint/press-not-click.grit`). Keep one only where a
  press starts a drag or pan, with `// biome-ignore lint/plugin: <why>`.

## Running tests

- The full e2e suite (`mise run e2e:test`, or `mise run check`) takes ~25 minutes.
  Run it only occasionally or when asked.
- While working, run the one covering test
  (`bun --bun test ./file.browser.ts -t "<name>"`), `bun --bun run check` in
  `webapp` and `e2e`, and `cargo clippy`.
