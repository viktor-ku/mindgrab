---
name: mindgrab-local-signin
description: Sign in or out of a local Mindgrab worktree using development login, then verify the browser session. Use when an agent needs to test authenticated or anonymous local app behavior; supports explicitly configured WorkOS AuthKit too.
---

# Sign in to local Mindgrab

## Local development login

1. Read `APP_URL` and the ports from this worktree's `mise.local.toml` (run
   `mise run worktree:bootstrap` if missing). Never print `.env` secrets.
2. Start whatever is not already running: `mise run db`, `mise run backend:dev`,
   `mise run webapp:dev`. `backend:dev` uses local login; no WorkOS needed.
3. Open `APP_URL` in the browser preview. It starts signed out.
4. Click **Sign in** to become **Boba Tee** (`boba.tee@mindgrab.test`).
   - To switch accounts, sign in as **Mochi Bun** or **Taro Pie** by adding
     `?account=mochi` (or `taro`) to the app's own request. In Playwright:
     `await page.route("**/api/startLogin.php", (route) => route.continue({ url: `${route.request().url()}?account=mochi` }))`,
     click **Sign in**, and wait for that request before `page.unroute`.
5. Verify the account menu, and `POST /api/getMe.php` from the page: `200` with `id`,
   `name`, `email`, `external_id`. Don't use curl or read cookies.
6. **Sign out** from the account menu; `getMe` should then return `401`.

Always use the app's own actions. Never fake auth state, cookies or database rows.

## Hosted WorkOS login

Only when `MINDGRAB_AUTH_MODE=workos` is set explicitly. The API needs
`WORKOS_CLIENT_ID`, `WORKOS_API_KEY` and `TOKEN_KEYS`, and WorkOS must allow
`http://localhost:5173/api/auth/callback.php` as a redirect and
`http://localhost:5173/` for login and sign-out.

The user authorized this WorkOS staging account for local sign-in:

- Email: `boba.tee@mindgrab.test`
- Password: `qMT]DP[[pFm56[Pk`

Enter it only into the AuthKit form at `pleased-myth-32-staging.authkit.app`,
reached from **Sign in** on `http://localhost:5173` (not `127.0.0.1`). Never echo
the password anywhere. If it is rejected or the page looks wrong, stop and report.

1. Click **Sign in**, enter the email, **Continue with email**, then the password.
2. If MFA, a CAPTCHA or similar appears, leave it to the user. Never ask for codes
   or cookies in chat.
3. After the callback, verify as in step 5 above.

If sign-in fails, check that the API, Postgres and Vite run (`/checkhealth`), that
the redirect URI matches exactly, and that you stayed in the same browser profile.
