# akli-infrastructure

Terraform for [akli.dev](https://akli.dev): the SSR site (a streaming Lambda Function URL with S3 failover) on CloudFront, the per-app subdomains, the Pokedex, Auth, Recipes and Paper Plane APIs, api.akli.dev, images.akli.dev, Route 53 and ACM. Everything lives in one AWS account, in `eu-west-2`, with the CloudFront certificates in `us-east-1`.

The migration to Terraform is recorded in [spec 0001](docs/specs/0001-terraform-migration.md) and ADR 0001 in [`docs/adr/`](docs/adr/).

## Layout

```
terraform/
  bootstrap/            # state bucket + CI's plan/apply roles; applied by the owner
  prod/                 # all of akli.dev, in one state; applied by CI on main
  modules/
    app-site/           # bucket + distribution + OAC + records + Deploy Role
    http-api/           # HTTP API + throttled default stage + routes + optional JWT authoriser
    lambda-function/    # function + role + log group, from a built zip
functions/              # Lambda handlers by service, with their Jest tests
  build.ts              # esbuild → one deterministic zip per function in functions/dist/
scripts/                # owner-run scripts (Paper Plane moderation, orphaned recipe images)
test/scripts/           # Jest tests for scripts/
assets/errors/404.html  # images.akli.dev's error page
```

- **[`terraform/bootstrap`](terraform/bootstrap/README.md)** creates the `akli-terraform-state-<account>` state bucket (versioned, encrypted, TLS-only, native S3 lockfiles) and the two OIDC roles CI assumes. The owner applies it from a laptop.
- **[`terraform/prod`](terraform/prod/README.md)** is the only other root, one file per service: `dns.tf`, `certificates.tf`, `github_oidc.tf`, `site.tf`, `app_sites.tf`, `images.tf`, `api.tf`, `pokedex.tf`, `auth.tf`, `recipes.tf`, `paper_plane.tf`. Its README says what each file holds.
- **Modules** exist only where something repeats: four App Sites, four HTTP APIs and eight functions. Everything else is plain resources in `prod`.

The `aws` provider defaults to `eu-west-2`, and the `aws.us_east_1` alias carries the CloudFront certificates.

### What runs where

| Hostname                                       | Serves                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| akli.dev, www.akli.dev                         | SSR function (Node 24, arm64) behind CloudFront, failing over to the `akli-site-<account>` bucket on 5xx. Static assets and `images/*` come straight from the bucket. See [ADR 0002](docs/adr/0002-ssr-on-a-streaming-function-url-with-s3-failover.md) |
| pokedex., sandbox., storybook., plane.akli.dev | App Sites: each app's own `akli-<app>-<account>` bucket root, SPA fallback through error responses (403/404 → `/index.html`, 200). See [ADR 0003](docs/adr/0003-each-app-gets-its-own-subdomain-bucket-and-deploy-role.md)                              |
| api.akli.dev                                   | One distribution in front of the four HTTP APIs: `/pokedex/*` to Pokedex, `/auth/*` to Auth, `/recipes*` and `/me/*` to Recipes, `/paper-plane/*` to Paper Plane                                                                                        |
| images.akli.dev                                | `recipes/*` from the recipe-images bucket, `blog/*` from the site bucket; anything else is denied by a CloudFront Function                                                                                                                              |

### APIs

| API               | Throttle (default stage) | Notes                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pokedex-api`     | 20 req/s, burst 40       | Read-only on `pokedex-pokemon`. Cached 5 min at the edge                                                                                                                                                                                                                                                                                                    |
| `auth-api`        | 5 req/s, burst 10        | Cognito `akli-auth-user-pool`. JWT authoriser on every route but login, refresh and confirm-new-password. Three alarms, no actions                                                                                                                                                                                                                          |
| `recipes-api`     | 20 req/s, burst 40       | `recipes` table and the recipe-images bucket; uploads under `uploads/` trigger the `sharp` resizer. Every row that leaves the table, deleted or an expired Draft, reaches the `recipes-image-cleanup` function through the table's stream, which deletes its slug's images (ADR 0004). Public reads cached 60 s keyed on Origin, `/recipes/admin*` uncached |
| `paper-plane-api` | 20 req/s, burst 40       | Leaderboard scored by re-running `@akli-dev/paper-plane`. Top list cached 30 s. Trusts `CloudFront-Viewer-Address` only on requests carrying the `X-Origin-Verify` secret                                                                                                                                                                                   |

Throttling the default stage also caps direct `execute-api` calls, so nothing reaches a function faster than the stage allows.

### Security

- Every bucket blocks public access and denies non-TLS requests. CloudFront reaches buckets through Origin Access Control only.
- HTTPS redirect with HSTS (1 year, preload), `X-Frame-Options: DENY` (Storybook: `SAMEORIGIN`), `X-Content-Type-Options: nosniff`.
- No long-lived AWS keys anywhere. CI and every app repo authenticate through GitHub OIDC.

## Getting started

Node is pinned in `.nvmrc`, Terraform in `.terraform-version` (e.g. `tfenv install`). Use pnpm, not npm or yarn.

```bash
pnpm install
pnpm build    # functions/dist/*.zip, which terraform/prod reads
```

To plan `prod` locally, with admin credentials for the account in your shell (`aws login`):

```bash
cd terraform/prod
terraform init -backend-config="bucket=akli-terraform-state-$(aws sts get-caller-identity --query Account --output text)"
terraform plan
```

The state bucket's name holds the account ID, which stays out of the repo, so `init` always passes it in. Don't apply `prod` from a laptop: merge to `main` and let CI apply.

## Scripts

| Command                      | Description                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build`                 | Bundle each function with esbuild into a deterministic zip in `functions/dist/` (Node 24, arm64; `sharp`'s linux-arm64 binary goes in the resizer's zip)                                                                              |
| `pnpm test`                  | Run the Jest tests (handlers, the build, scripts, and each contract suite against its in-memory adapter). Needs no Docker                                                                                                             |
| `pnpm test:contract`         | Run the contract suites (recipe persistence, Paper Plane entries store and rate limiter) against their DynamoDB adapters. Needs DynamoDB Local on port 8000 (`docker run -p 8000:8000 amazon/dynamodb-local`), or `DYNAMODB_ENDPOINT` |
| `pnpm lint`                  | Lint with Oxlint, failing on warnings                                                                                                                                                                                                 |
| `pnpm lint:fix`              | Lint with Oxlint and apply its fixes                                                                                                                                                                                                  |
| `pnpm format`                | Format with Oxfmt, sorting imports (Terraform is left to `terraform fmt`)                                                                                                                                                             |
| `pnpm check:format`          | Check formatting with Oxfmt                                                                                                                                                                                                           |
| `pnpm typecheck`             | Type-check the TypeScript                                                                                                                                                                                                             |
| `pnpm paper-plane:moderate`  | Delete or rename a Paper Plane leaderboard entry (see "Paper Plane moderation")                                                                                                                                                       |
| `pnpm recipe-images:orphans` | Report, or with `--apply` delete, recipe images no recipe holds (see "Orphaned recipe images")                                                                                                                                        |

Terraform checks, from the repo root:

| Command                                          | Description                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `terraform fmt -recursive`                       | Format every root and module                                                                                                         |
| `terraform -chdir=<dir> test`                    | `terraform test` against a mocked AWS provider, no credentials needed (after `init -backend=false`). Each root and module has suites |
| `tflint --recursive --config "$PWD/.tflint.hcl"` | Lint with the AWS ruleset                                                                                                            |
| `trivy config terraform/`                        | Security scan. Accepted findings, each with a reason, are in `.trivyignore`                                                          |

## CI/CD

One workflow, [`.github/workflows/terraform.yml`](.github/workflows/terraform.yml):

- **Pull requests to `main`:** `pnpm typecheck`, `build`, `test`, `test:contract` (against a DynamoDB Local service container), `lint` and `check:format`, then `terraform fmt -check`, `validate` and `test` over every root and module, `tflint` and `trivy config`. Then a `terraform/prod` plan through the `akli-infrastructure-plan` role (read-only), posted as one PR comment that is updated on each push. Dependabot PRs get every check but no plan, since they can't assume roles.
- **Push to `main`:** build, test, then `terraform plan -out` and `terraform apply` of that plan on `terraform/prod` through the `akli-infrastructure-apply` role. There is no approval step.
- **Manual:** `workflow_dispatch` from `main` runs the same apply.

`bootstrap` is never applied by CI, because the roles it creates are the ones CI assumes. Dependabot opens weekly updates for npm, GitHub Actions and the Terraform providers.

The app repos (`personal-website`, `pokedex`, `sand-box`, `akli-ui`, `paper-plane`) deploy themselves through Deploy Roles (`personal-website-deploy`, `pokedex-deploy`, `sandbox-deploy`, `storybook-deploy`, `paper-plane-deploy`). Each trusts only its own repo on `main` and reaches only its own bucket and distribution; personal-website's can also update the SSR function's code. Terraform owns the SSR function's configuration and ignores its code.

## Paper Plane releases

The Paper Plane API scores every submission by re-running the flight simulation from `@akli-dev/paper-plane`, pinned to an exact version in `package.json`. It accepts only submissions made under its own simulation version, and answers anything else with `409 version-mismatch` ("please reload").

When the pin changes, `terraform apply` rescores the leaderboard. An `aws_lambda_invocation` in `terraform/prod/paper_plane.tf` is keyed on the pin, read from `package.json`, and on the hash of the rescore function's zip, so it invokes the rescore once whenever either changes, after the table and the new leaderboard handler are in place. The rescore flies every stored entry's design and throw again, rewrites its distance, silhouette and simulation version, and the `by-distance` index reorders the leaderboard from the new distances. Entries already flown under the pinned physics are left alone, so running it again is safe. Any other change to the rescore function's code also runs it, at the cost of one table scan, and so does the first apply.

While the rescore runs, a submission that does not beat its player's stored entry rescores that entry first if it is still on older physics, so nobody's new best is judged against an old distance.

Limits:

- The rescore is one Lambda invocation, capped at 15 minutes. A leaderboard big enough to near the cap needs the work split up first.
- There is no rollback. If the rescore fails, the apply fails, and the new handler stays live. Results stay correct, because the handler rescores an old-physics entry when it meets one, but entries the rescore didn't reach stay on old distances in the leaderboard until it finishes. Fix the failure and apply again: the invocation didn't complete, so the next apply runs it again and finishes the job.

Release a physics change in this order:

1. Publish the new core version from [paper-plane](https://github.com/vandelay87/paper-plane) (its Changesets release workflow).
2. Bump the `@akli-dev/paper-plane` pin here and apply. Rescoring runs during the apply.
3. Deploy the game from paper-plane.

Between steps 2 and 3, players on the old game get "please reload" when they submit. Their personal best stays saved in the browser and is submitted again on the next load.

## Paper Plane moderation

There is no admin UI. To moderate the leaderboard, run the moderation script locally with AWS credentials that can write the `paper-plane-entries` table in `eu-west-2`:

```bash
pnpm paper-plane:moderate delete <playerId>
pnpm paper-plane:moderate rename <playerId> <new display name>
```

- `delete` removes the player's entry and prints the name and distance it had. It is not a ban: the player can submit again.
- `rename` applies the API's display-name rules and refuses any name the API would refuse. Everything after the player ID is the new name, so it needs no quotes.

Both exit 1 when the player has no entry or the name is refused, and 2 on bad usage. Entries are keyed by player ID; find one in the table by its display name.

The top list is cached at the edge for 30 s, so a deleted or renamed entry can still show there for up to 30 s after the script succeeds.

## Orphaned recipe images

The `recipes-image-cleanup` function removes the images of every recipe deleted or expired since it was deployed (ADR 0004). Images orphaned before then are removed once by a script, run locally with AWS credentials that can read the `recipes` table and list and delete in the recipe image bucket in `eu-west-2`:

```bash
pnpm recipe-images:orphans          # dry run: lists what it would delete
pnpm recipe-images:orphans --apply  # deletes it
```

A slug prefix under `recipes/` or `uploads/recipes/` is orphaned when no row in the table holds its slug. An expired Draft that DynamoDB has not deleted yet still holds its slug, because the stream cleans its images up when the row goes. Objects written after the script started are kept, so a recipe created on an orphaned slug mid-run keeps its new images. The script finds the bucket from the account of the credentials it runs with. It exits 2 on bad usage.

## Tags

The provider's `default_tags` put these on every resource:

| Tag         | Value      |
| ----------- | ---------- |
| Owner       | Akli       |
| CostCenter  | Website    |
| Environment | production |
| ManagedBy   | Terraform  |

Each service file adds `Project`: `akli-website`, `akli-<app>` for App Sites, `akli-images`, `akli-api`, `pokedex`, `auth`, `recipes` or `paper-plane`.
