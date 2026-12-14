# akli.dev is server-rendered by a streaming Lambda Function URL, with the static bucket as failover

akli.dev's pages are server-rendered so crawlers and link previews see real per-page HTML and meta tags, not an empty SPA shell. The renderer is a Lambda behind a Function URL in `RESPONSE_STREAM` mode, signed by CloudFront through an Origin Access Control, so HTML streams progressively and nothing can call the function except CloudFront. CloudFront puts that origin in an origin group with the site bucket: on a 5xx from the renderer, the request falls through to the static build, so a broken renderer degrades the site to the old SPA instead of taking it down. The renderer's code is shipped by `personal-website`, not by this repo, which owns only the function's configuration.

## Considered options

- **Prerendering at build time**: enough for a handful of static pages, but does not reach dynamic routes.
- **HTTP API Gateway in front of the Lambda** (the first version): API Gateway buffers the whole response, which defeats streaming, and added a hop and per-request cost while doing nothing but pass requests through.
- **Lambda@Edge**: more moving parts and regions than one site needs.
