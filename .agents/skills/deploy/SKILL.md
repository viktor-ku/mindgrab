---
name: deploy
description: Deploy Mindgrab to production on Railway by moving the `live` branch to `main`, watching the build and rollout, verifying mindgrab.app, and fixing failures with an immediate hotfix on `main` followed by another golive. Use when asked to deploy, ship, release, go live, or fix a broken production deploy.
---

# Deploy Mindgrab to production

Railway builds services `mindgrab` (API, `https://api.mindgrab.app`, healthcheck `/`)
and `web` (`https://mindgrab.app`) from the `live` branch. See `backend/README.md`.

**`live` is only ever a copy of `main`.** Land every change, hotfixes included, on
`main` through a CodeRabbit-approved pull request, then run `mise run golive`. Never
commit or push anything else to `live`.

Use the Railway CLI (prefix `PATH="$HOME/.railway/bin:$PATH"` if missing). Define
the target in every command, as an array:

```sh
R=(-p 8b285039-3bb1-4136-a31d-5fede17bc0e8 -e production -s mindgrab)
```

Never delete, disconnect or recreate services, volumes or domains, or run
`railway down`. If the CLI is logged out, use the Bitwarden item `RAILWAY_TOKEN` as
the `RAILWAY_TOKEN` variable, without printing it.

## 1. Preflight

1. In the main checkout, `git switch main && git fetch origin`. Fast-forward if
   behind; if ahead or diverged, stop and ask.
2. Record `<live-sha>` (`git rev-parse origin/live`). If
   `git log --oneline main..<live-sha>` prints anything, stop: those commits would
   be lost. Bring them to `main` through a pull request first, then restart.
3. Show what ships: `git log --oneline <live-sha>..main` and `git diff --stat`. If
   empty, stop, unless asked to redeploy (`railway redeploy "${R[@]}" -y`).
4. Review the diff for risk before golive:
   - **Schema.** `backend/schema.sql` runs on startup and cannot be rolled back. Keep
     changes additive and compatible with live code; ask about anything destructive.
   - **New variables.** Set them with `railway variable set KEY=value "${R[@]}"
     --skip-deploys`. `VITE_*` values also need an `ARG` in `webapp/Dockerfile`.
   - **Dockerfiles.** Keep cache mount IDs starting `s/<service-id>-`.
   - **Shared core.** Services deploy independently; keep the API compatible with
     the served webapp.
   - **Auth and routes.** If `APP_URL`, the callback path or the `/` healthcheck
     moves, update WorkOS (ask the user), `WORKOS_REDIRECT_URI` and the Railway
     `healthcheckPath` first, or the deploy fails.
5. For code changes, run `mise run webapp:build`, and `mise run backend:test` if the
   backend changed. Skip the full e2e suite unless asked. If a check fails, fix it
   through a pull request and restart.
6. Record the rollback target:
   `railway deployment list "${R[@]}" --limit 10 --json | jq -r 'map(select(.status=="SUCCESS"))[0] | "\(.id) \(.meta.commitHash)"'`.

## 2. Go live

```sh
mise run golive <live-sha>
git fetch origin && test "$(git rev-parse origin/live)" = "$(git rev-parse main)"
```

If the lease rejects the push, `live` moved: restart the preflight.

## 3. Monitor

Run in the background for each affected service (`SERVICE=web` for the webapp) and
wait for it to exit; builds take several minutes:

```sh
.agents/skills/deploy/scripts/wait-for-deploy.sh "$(git rev-parse main)" 1800
```

It exits `0` on success, `1` on failure, `2` on timeout. If it stays `NOT_FOUND` for
3 minutes, check the service still tracks `live` and the commit matches its watch
patterns. Services whose files did not change do not deploy.

Then verify:

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' https://api.mindgrab.app/   # 200; 503 = no database
curl -sS -o /dev/null -D - https://api.mindgrab.app/ | grep -i '^x-powered-by: PHP/8\.3\.14'
curl -sS -X POST -H 'x-mindgrab-account: probe' https://api.mindgrab.app/api/getMe.php | grep -q '"code":"invalid_request"' && echo fence ok
curl -fsS https://mindgrab.app/ | grep -q '<div id="root"\|<script' && echo webapp ok
railway logs "${R[@]}" --since 10m --filter '@level:error'
railway logs "${R[@]}" --http --since 10m --filter '@httpStatus:>=500'
```

Without `fence ok`, an edge is dropping the account fence header: treat the deploy
as failed. Check again after 5 minutes, since a crash loop shows up late.

A failed build or healthcheck leaves the old deployment serving. A crash after
going live, a 503 or a spike of 5xx affects users: mitigate first (4.2).

## 4. Fix failures

### 4.1 Diagnose

```sh
railway logs <deployment-id> "${R[@]}" --build -n 300
railway logs <deployment-id> "${R[@]}" --deployment -n 300
```

Decide whether it is code (fix on `main`) or config (fix in Railway).

### 4.2 Roll back an outage

```sh
railway redeploy "${R[@]}" --commit <last-good-sha> -y
.agents/skills/deploy/scripts/wait-for-deploy.sh <last-good-sha>
```

Use `-s web` and `SERVICE=web` for the webapp. A rollback cannot undo a schema
change; if that broke the old code, fix forward and tell the user.

### 4.3 Hotfix

1. Branch from `origin/main` and make the smallest fix. Verify it locally
   (`docker build .` for build failures).
2. Commit through the hooks (never `--no-verify`), open a pull request, get
   CodeRabbit's approval and merge.
3. Rerun the preflight. After a rollback, review `<last-good-sha>..main`.
4. `mise run golive <live-sha>` and monitor again.

For config, `railway variable set` without `--skip-deploys` redeploys; a changed
`VITE_*` needs `railway redeploy … -s web --from-source -y`. Record lasting
settings in `backend/README.md` on `main`.

Stop after two failed hotfixes, make sure production serves a good deployment, and
report with logs and diagnosis.

## 5. Report

Summarize the shipped range and commits, the deployment ID and status, the check
results, any hotfixes or rollbacks, and anything left for the user.
