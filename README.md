# akli-infrastructure

AWS CDK infrastructure for [akli.dev](https://akli.dev). Manages the SSR site (Lambda with S3 failover) and static assets on CloudFront, the per-app subdomains, the Pokedex, Auth, Recipe and Paper Plane APIs, images.akli.dev, Route 53 and ACM.

## Architecture

Twelve CDK stacks deployed across regions:

| Stack | Region | Resources |
|-------|--------|-----------|
| CertificateStack | us-east-1 | Route 53 hosted zone, ACM certificates (required by CloudFront) |
| AkliInfrastructureStack | eu-west-2 | S3 buckets (site, Pokedex, Sandbox, Storybook, PaperPlane), CloudFront distribution, Route 53 records, IAM users, GitHub OIDC provider, per-app deploy roles |
| PokedexStack | eu-west-2 | DynamoDB table, HTTP API Gateway (throttled to 20 req/s, burst 40), Lambda handlers |
| PaperPlaneStack | eu-west-2 | DynamoDB entries table, rate-limit table, origin secret for CloudFront's `X-Origin-Verify` header, HTTP API Gateway (throttled to 20 req/s, burst 40, shared by reads and writes), Lambda handler for the Paper Plane leaderboard, rescore Lambda run by a CDK Trigger on deploy |
| AuthStack | eu-west-2 | Cognito user pool, HTTP API Gateway (throttled to 5 req/s, burst 10), Lambda handlers, JWT authoriser, CloudWatch alarms |
| RecipeStack | eu-west-2 | DynamoDB table, S3 image bucket, HTTP API Gateway (throttled to 20 req/s, burst 40), Lambda handlers (CRUD, image upload, image resizer), JWT authoriser |
| ImagesStack | eu-west-2 | CloudFront distribution for images.akli.dev, OACs, Route 53 records — serves recipe images from the recipe-images bucket under `recipes/*` and blog images from the site bucket (`AkliInfrastructureStack`) under `blog/*` |
| ApiStack | eu-west-2 | CloudFront distribution for api.akli.dev, routes to Pokedex, Auth, Recipe and Paper Plane APIs; caches the Paper Plane top list (`/paper-plane/entries`) for 30 s and the public recipe reads (`/recipes`, `/recipes/*`) for 60 s, with `/recipes/admin*` uncached |
| PokedexSiteStack | eu-west-2 | CloudFront distribution for pokedex.akli.dev, OAC, Route 53 records — serves the Pokedex app from its own bucket root (`AppSiteStack`) |
| SandboxSiteStack | eu-west-2 | CloudFront distribution for sandbox.akli.dev, OAC, Route 53 records — serves the Sand-box app from its own bucket root (`AppSiteStack`) |
| StorybookSiteStack | eu-west-2 | CloudFront distribution for storybook.akli.dev, OAC, Route 53 records — serves the `akli-ui` Storybook build from its own bucket root (`AppSiteStack`) |
| PaperPlaneSiteStack | eu-west-2 | CloudFront distribution for plane.akli.dev, OAC, Route 53 records — serves the Paper Plane game from its own bucket root (`AppSiteStack`) |

`PokedexSiteStack`/`SandboxSiteStack`/`StorybookSiteStack`/`PaperPlaneSiteStack` are all instances of the same reusable `AppSiteStack` class (`lib/app-site-stack.ts`), parameterised per app — the intended pattern for any future per-app subdomain.

**Migration complete:** Pokedex and Sand-box have fully cut over from path-based routing (`akli.dev/apps/pokedex`, `akli.dev/apps/sand-box`) to the dedicated subdomains above. The old `apps/pokedex*`/`apps/sand-box*` behaviours and the `subdirectoryIndexHandler` CloudFront Function have been removed from `AkliInfrastructureStack` (see `docs/adr/0003-each-app-gets-its-own-subdomain-bucket-and-deploy-role.md`). Stale `apps/pokedex/`/`apps/sand-box/`-prefixed content still needs deleting from `PokedexBucket`/`SandboxBucket` (tracked separately).

```
Route 53 (akli.dev, www.akli.dev)
  → CloudFront (HTTPS, compression, security headers)
    → Lambda Function URL (SSR, RESPONSE_STREAM) with S3 failover on 5xx
    → S3 (private, OAC) for static assets
```

### CloudFront behaviours

- **Default (SSR):** Lambda Function URL origin with S3 failover (OriginGroup, 5xx), 60s TTL, query string forwarding
- **Static assets (*.js, *.css, etc.):** S3 origin, optimised caching
- **images/*:** S3 origin, 30-day default TTL, 365-day max, query string caching
- **pokedex.akli.dev, sandbox.akli.dev, storybook.akli.dev, plane.akli.dev (own distributions):** each app's bucket root as origin, `errorResponses` (403/404 → `/index.html`, 200) for proper SPA fallback instead of a CloudFront Function

### Security

- S3 public access blocked, SSL enforced
- HTTPS redirect with HSTS (1 year, preload)
- X-Frame-Options: DENY, X-Content-Type-Options: nosniff
- Origin Access Control (only CloudFront can reach S3)

## Stack

- AWS CDK 2 + TypeScript
- pnpm

## Getting started

```bash
pnpm install
```

Create a `.env` file:

```
CDK_DEFAULT_ACCOUNT=<account-id>
CDK_DEFAULT_REGION=eu-west-2
```

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm typecheck` | Type-check the TypeScript |
| `pnpm build` | Bundle each Lambda into a deterministic zip in `functions/dist/` |
| `pnpm watch` | Watch mode compilation |
| `pnpm test` | Run Jest tests |
| `pnpm lint` | Run ESLint across the project |
| `pnpm cdk diff --all` | Preview infrastructure changes |
| `pnpm cdk synth` | Generate CloudFormation templates |
| `pnpm paper-plane:moderate` | Delete or rename a Paper Plane leaderboard entry (see "Paper Plane moderation") |

## CI/CD

GitHub Actions workflow on `.github/workflows/deploy.yml`:

- **PRs to main:** runs `cdk diff`, which should stay empty
- **Push to main:** nothing deploys. The CDK stacks are frozen: their last deploy retained every resource Terraform adopts (#318), and nobody may run `cdk deploy` until the cutover deletes them. Terraform applies on `main` once the cutover is done

One IAM user with credentials stored in Secrets Manager, used by CI for `cdk diff` until the cutover deletes it:
- `cdk-github-actions`

A GitHub OIDC provider (`token.actions.githubusercontent.com`) and per-app IAM roles let `personal-website`, `pokedex`, `sand-box`, `akli-ui` (Storybook), and `paper-plane` deploy without long-lived static credentials — each role trusts only its own repo on `main` and can only touch its own S3 bucket:
- `personal-website-deploy`, `pokedex-deploy`, `sandbox-deploy`, `storybook-deploy`, `paper-plane-deploy`

Each app's dedicated distribution (`PokedexSiteStack`/`SandboxSiteStack`/`StorybookSiteStack`/`PaperPlaneSiteStack`) serves its own dedicated bucket (`PokedexBucket`/`SandboxBucket`/`StorybookBucket`/`PaperPlaneBucket`) root, so each OIDC deploy role only ever needs access to its own bucket. The legacy shared `github-actions-deploy` IAM user and its static-key credential, used before this OIDC migration, have been removed.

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

## Tags

All resources are tagged with:

| Tag | Value |
|-----|-------|
| Owner | Akli |
| CostCenter | Website |
| Project | akli-website |
| Environment | production |
| ManagedBy | CDK |
