# Each app is an App Site: its own subdomain, distribution, certificate, bucket and Deploy Role

Apps other than the main site (Pokedex, Sand-box, Storybook, Paper Plane) are each served from their own subdomain of akli.dev by their own CloudFront distribution, out of the root of their own private bucket, with their own ACM certificate. SPA fallback is CloudFront's error responses (403/404 → `/index.html`, 200), with no CloudFront Function. Each app repo publishes through its own Deploy Role, assumed by GitHub OIDC, that trusts only that repo's `main` and can touch only that app's bucket. No app repo holds long-lived AWS keys.

Adding an app means adding one more App Site, not new routing logic on a shared distribution.

## Considered options

- **Path-based apps on the main distribution** (`akli.dev/apps/<name>`, the original setup): needed a CloudFront Function per app for index fallback, which never did true SPA routing, and every app shared the site bucket.
- **One shared deploy user with a static key** (the original setup): every app's CI could overwrite every other app and the SSR code, and the key never expired.
- **A wildcard certificate for app subdomains**: workable, but per-subdomain certificates keep one app's certificate problem from touching another's.
