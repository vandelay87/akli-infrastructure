# prod

The Terraform root for all of akli.dev, in one state (spec [0001](../../docs/specs/0001-terraform-migration.md)). It builds on the modules in [`../modules`](../modules):

- **`lambda-function`**: a function from a built zip on `nodejs24.x` and `arm64`, its execution role with the inline policy passed in, and its log group (30-day retention by default).
- **`http-api`**: an HTTP API whose default stage is always throttled, its routes and Lambda integrations, and an optional JWT authoriser.
- **`app-site`**: an App Site: a hardened bucket, a distribution with OAC and SPA fallback, A/AAAA records, and the app's Deploy Role scoped to that bucket.

The `aws` provider defaults to `eu-west-2`. The `aws.us_east_1` alias carries the CloudFront certificates.

## What each file holds

Resources that hold data or are referenced from outside this repo (tables, the user pool, the recipe-images bucket, the distributions, certificates, the zone, the Deploy Roles) were adopted from the old CloudFormation stacks during the migration and keep their original names and IDs. Everything else was created under `<service>-<purpose>` names. The import blocks went once the cutover was done (spec 0001); git history has them.

- **`dns.tf`**: the `akli.dev` hosted zone. Each service's records live beside the service.
- **`certificates.tf`**: the seven us-east-1 certificates (site with `www`, api, images, pokedex, sandbox, storybook, plane) and their DNS validation records, keyed by hostname. Each carries the `Project` tag of the service it serves. The App Site entries come from `app_sites.tf`, so a new App Site gets its certificate from its map entry.
- **`github_oidc.tf`**: the GitHub OIDC provider and personal-website's Deploy Role. The role trusts one exact `sub` claim, carried over character for character from the original role, and reaches the new site bucket, the site distribution and the SSR function through one `deploy` policy.
- **`app_sites.tf`**: pokedex, sandbox, storybook and plane through the `app-site` module, one map entry each (ADR [0003](../../docs/adr/0003-each-app-gets-its-own-subdomain-bucket-and-deploy-role.md)). Each gets a new `akli-<app>-<account>` bucket; its distribution, A/AAAA records and Deploy Role are adopted. Each role reaches only its own bucket and distribution through one `deploy` policy. Storybook sends `X-Frame-Options: SAMEORIGIN`; the rest send `DENY`. Every App Site resource, certificate included, carries `Project = akli-<app>`.
- **`site.tf`**: akli.dev and www (ADR [0002](../../docs/adr/0002-ssr-on-a-streaming-function-url-with-s3-failover.md)). The new `akli-site-<account>` bucket is created; the site distribution, the SSR function, its Function URL and log group, and the A records are adopted. Terraform owns the SSR function's configuration (Node 24, arm64, a new `site-ssr` role) and ignores its code, which personal-website ships. The function keeps its original generated name, because personal-website deploys to it by name.
- **`pokedex.tf`**: the `pokedex-pokemon` table is adopted. The `pokedex-handler` function (read-only on the table) and the `pokedex-api` HTTP API (20 req/s, burst 40) are created.
- **`auth.tf`**: the `akli-auth-user-pool` user pool, the `akli-auth-client` client and the `admin` and `contributor` groups are adopted. The `auth-handler` and `auth-admin-handler` functions (90-day logs), the `auth-api` HTTP API (5 req/s, burst 10) with a JWT authoriser on every route but login, refresh and confirm-new-password, and three alarms (failed logins and each function's errors) are created. The client states its 1-hour ID token, which was Cognito's default before.
- **`recipes.tf`**: the `recipes` table (point-in-time recovery on, as today, and a stream of removed rows' old images) and the `akli-recipe-images-<account>-eu-west-2` bucket are adopted, with each part of the bucket's configuration managed. The `recipes-handler`, `recipes-image-handler` and `recipes-image-resizer` functions, the `recipes-api` HTTP API (20 req/s, burst 40) with a JWT authoriser on every route but the public reads (`GET /recipes`, `/recipes/{slug}`, `/recipes/tags`), and the bucket notification that sends `uploads/` to the resizer are created. The resizer runs on arm64 with `sharp`'s linux-arm64 binary in its zip. The `recipes-image-cleanup` function reads the table's stream, filtered to `REMOVE` events. For each removed row it lists the slug's `recipes/` and `uploads/recipes/` prefixes and deletes the objects last modified before the removal, so a new recipe on the same slug keeps its images. Deleting a recipe removes only the row; its images follow a few seconds later. A failing batch is retried three times, split to isolate the bad record, then sent to the `recipes-image-cleanup-failures` queue, which keeps it 14 days.
- **`images.tf`**: images.akli.dev. The distribution and its A/AAAA records are adopted. Its two OACs, the `images-default-deny` CloudFront Function, its cache and security-headers policies and the `errors/404.html` object (from `assets/errors/404.html`) are created. `recipes/*` and `errors/*` come from the recipe-images bucket and `blog/*` from the new site bucket. Neither bucket gives it `ListBucket`, so a missing image is a 403, which becomes a 404 with the error page.
- **`api.tf`**: api.akli.dev. The distribution and its A record are adopted and repointed at the four new HTTP APIs, one origin each. Its cache, origin-request and security-headers policies are created. `/paper-plane/entries` is cached 30 s (keyed on Origin and `cursor`). `/recipes` and `/recipes/*` are cached 60 s, keyed on Origin, with `/recipes/admin*` uncached and matched first. `/pokedex/*` keeps its 5-minute cache, keyed on Origin and every query string. `/auth/*`, `/me/*` and the rest of `/paper-plane/*` are uncached. The Paper Plane origin gets `X-Origin-Verify` from the adopted origin secret, so the value is in state.
- **`paper_plane.tf`**: the `paper-plane-entries` table (point-in-time recovery on, as today), the `paper-plane-rate-limits` table and the `paper-plane/origin-verify` secret are adopted; the secret's generated value stays as it is. The `paper-plane-handler` function, the `paper-plane-api` HTTP API (20 req/s, burst 40, shared by reads and writes), the `paper-plane-rescore` function and an `aws_lambda_invocation` that runs it are created. The invocation reruns whenever the `@akli-dev/paper-plane` pin in `package.json` or the rescore zip changes, and a failed rescore fails the apply (see the repo README, "Paper Plane releases").

State lives in the bucket created by [`bootstrap`](../bootstrap), under `prod/terraform.tfstate`. Keep it under `prod/`, because the plan role can write only `prod/*.tflock`. The bucket name contains the account ID, so `terraform init` passes it in:

```sh
terraform init -backend-config="bucket=akli-terraform-state-$(aws sts get-caller-identity --query Account --output text)"
terraform plan
```

## Tests

The root's own suites in `tests/` check the wiring, such as each Deploy Role reaching only its own bucket. They override the adopted resources' IDs and ARNs so the plan knows them:

```sh
terraform init -backend=false
terraform test
```

Each module has `terraform test` suites against a mocked AWS provider, so they need no credentials:

```sh
cd ../modules/app-site   # or http-api, lambda-function
terraform init -backend=false
terraform test
```
