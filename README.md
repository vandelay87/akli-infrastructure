# akli-infrastructure

AWS CDK infrastructure for [akli.dev](https://akli.dev). Manages the SSR site (Lambda with S3 failover) and static assets on CloudFront, the per-app subdomains, the Pokedex, Auth, Recipe and Paper Plane APIs, images.akli.dev, Route 53 and ACM.

## Architecture

Twelve CDK stacks deployed across regions:

| Stack | Region | Resources |
|-------|--------|-----------|
| CertificateStack | us-east-1 | Route 53 hosted zone, ACM certificates (required by CloudFront) |
| AkliInfrastructureStack | eu-west-2 | S3 buckets (site, Pokedex, Sandbox, Storybook, PaperPlane), CloudFront distribution, Route 53 records, IAM users, GitHub OIDC provider, per-app deploy roles |
| PokedexStack | eu-west-2 | DynamoDB table, HTTP API Gateway, Lambda handlers |
| PaperPlaneStack | eu-west-2 | DynamoDB entries table, rate-limit table, HTTP API Gateway, Lambda handler for the Paper Plane leaderboard |
| AuthStack | eu-west-2 | Cognito user pool, HTTP API Gateway, Lambda handlers, JWT authoriser, CloudWatch alarms |
| RecipeStack | eu-west-2 | DynamoDB table, S3 image bucket, HTTP API Gateway, Lambda handlers (CRUD, image upload, image resizer), JWT authoriser |
| ImagesStack | eu-west-2 | CloudFront distribution for images.akli.dev, OACs, Route 53 records — serves recipe images from the recipe-images bucket under `recipes/*` and blog images from the site bucket (`AkliInfrastructureStack`) under `blog/*` |
| ApiStack | eu-west-2 | CloudFront distribution for api.akli.dev, routes to Pokedex, Auth, Recipe and Paper Plane APIs |
| PokedexSiteStack | eu-west-2 | CloudFront distribution for pokedex.akli.dev, OAC, Route 53 records — serves the Pokedex app from its own bucket root (`AppSiteStack`) |
| SandboxSiteStack | eu-west-2 | CloudFront distribution for sandbox.akli.dev, OAC, Route 53 records — serves the Sand-box app from its own bucket root (`AppSiteStack`) |
| StorybookSiteStack | eu-west-2 | CloudFront distribution for storybook.akli.dev, OAC, Route 53 records — serves the `akli-ui` Storybook build from its own bucket root (`AppSiteStack`) |
| PaperPlaneSiteStack | eu-west-2 | CloudFront distribution for plane.akli.dev, OAC, Route 53 records — serves the Paper Plane game from its own bucket root (`AppSiteStack`) |

`PokedexSiteStack`/`SandboxSiteStack`/`StorybookSiteStack`/`PaperPlaneSiteStack` are all instances of the same reusable `AppSiteStack` class (`lib/app-site-stack.ts`), parameterised per app — the intended pattern for any future per-app subdomain.

**Migration complete:** Pokedex and Sand-box have fully cut over from path-based routing (`akli.dev/apps/pokedex`, `akli.dev/apps/sand-box`) to the dedicated subdomains above. The old `apps/pokedex*`/`apps/sand-box*` behaviours and the `subdirectoryIndexHandler` CloudFront Function have been removed from `AkliInfrastructureStack` (see `docs/prds/subdomain-per-app-migration.md`). Stale `apps/pokedex/`/`apps/sand-box/`-prefixed content still needs deleting from `PokedexBucket`/`SandboxBucket` (tracked separately).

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
| `pnpm build` | Compile TypeScript |
| `pnpm watch` | Watch mode compilation |
| `pnpm test` | Run Jest tests |
| `pnpm lint` | Run ESLint across the project |
| `pnpm cdk diff --all` | Preview infrastructure changes |
| `pnpm cdk deploy --all` | Deploy all stacks |
| `pnpm cdk synth` | Generate CloudFormation templates |
| `pnpm cdk bootstrap` | Bootstrap CDK in the AWS account |

## CI/CD

GitHub Actions workflow on `.github/workflows/deploy.yml`:

- **PRs to main:** runs `cdk diff` to preview changes
- **Push to main:** bootstraps, deploys all stacks, then invalidates the CloudFront cache

One IAM user with credentials stored in Secrets Manager, for this repo's own CDK bootstrap/deploy:
- `cdk-github-actions` — CDK bootstrap and deploy

A GitHub OIDC provider (`token.actions.githubusercontent.com`) and per-app IAM roles let `personal-website`, `pokedex`, `sand-box`, `akli-ui` (Storybook), and `paper-plane` deploy without long-lived static credentials — each role trusts only its own repo on `main` and can only touch its own S3 bucket:
- `personal-website-deploy`, `pokedex-deploy`, `sandbox-deploy`, `storybook-deploy`, `paper-plane-deploy`

Each app's dedicated distribution (`PokedexSiteStack`/`SandboxSiteStack`/`StorybookSiteStack`/`PaperPlaneSiteStack`) serves its own dedicated bucket (`PokedexBucket`/`SandboxBucket`/`StorybookBucket`/`PaperPlaneBucket`) root, so each OIDC deploy role only ever needs access to its own bucket. The legacy shared `github-actions-deploy` IAM user and its static-key credential, used before this OIDC migration, have been removed.

## Tags

All resources are tagged with:

| Tag | Value |
|-----|-------|
| Owner | Akli |
| CostCenter | Website |
| Project | akli-website |
| Environment | production |
| ManagedBy | CDK |
