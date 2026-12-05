# Webapp deployment

The frontend runs the shared Rust core as WebAssembly, so build from the
repository root, where the bindings can be generated.

## Deployment

The Railway `web` service builds `webapp/Dockerfile` and serves it with Caddy.
`webapp/Caddyfile` makes hashed `/assets/*` immutable, revalidates the rest, falls
back to `index.html`, and keeps up the PHP disguise (see
[`backend/README.md`](../backend/README.md)). Build arguments, set on `web`:
`VITE_BACKEND_URL` points at the API; `VITE_POSTHOG_KEY` enables analytics.

## Security headers

`webapp/Caddyfile` sets `X-Content-Type-Options`, `X-Frame-Options`,
`Referrer-Policy` and `Permissions-Policy`. `scripts/content-security-policy.ts`
writes the CSP from `VITE_BACKEND_URL`; add any new origin, inline script or
sign-in host there. It is Report-Only unless `CSP_HEADER=Content-Security-Policy`
is set on `web`.

## Local container

```sh
docker build -t mindgrab-web -f webapp/Dockerfile .
docker run --rm -p 8080:8080 mindgrab-web
```

The API is not included. For a local one, build with
`--build-arg VITE_BACKEND_URL=http://localhost:<port>` and run the API with
`APP_URL=http://localhost:8080/`. Without Docker: `mise run state:setup`, then
`mise run webapp:build`.
