# akli-infrastructure

AWS CDK infrastructure for akli.dev. Manages the SSR site (Lambda with S3 failover) and static assets on CloudFront, the per-app subdomains, the Pokedex, Auth, Recipe and Paper Plane APIs, images.akli.dev, Route 53 and ACM.

## Specs

Before implementing any new feature, check `docs/specs/` for a relevant spec and `docs/adr/` for decisions that touch the area. If a spec exists, read it fully and follow it. Do not add features beyond what the spec describes.

## Stack

- AWS CDK 2 + TypeScript
- Jest for testing
- Package manager: pnpm (do not use npm or yarn)

## Architecture

Twelve stacks deployed across regions:

- **CertificateStack** (us-east-1): Route 53 hosted zone + ACM certificates (CloudFront requires us-east-1)
- **AkliInfrastructureStack** (eu-west-2): S3 buckets (site, Pokedex, Sandbox, Storybook, PaperPlane), SSR Lambda, CloudFront, Route 53 records, the `cdk-github-actions` IAM user, Secrets Manager, GitHub OIDC provider and per-app deploy roles
- **PokedexStack** (eu-west-2): DynamoDB table, HTTP API Gateway (default stage throttled to 20 req/s, burst 40), Lambda handlers
- **PaperPlaneStack** (eu-west-2): DynamoDB table (one leaderboard entry per player, `by-distance` and `by-entry` indexes), a TTL'd rate-limit table (per-player and per-IP write counters), a generated origin secret that ApiStack sends as the `X-Origin-Verify` header so the handler only trusts `CloudFront-Viewer-Address` on requests through api.akli.dev, HTTP API Gateway (default stage throttled to 20 req/s, burst 40, shared by reads and writes), Lambda handler that re-runs the flight simulation from `@akli-dev/paper-plane` (pinned to an exact version), and a rescore Lambda that a CDK Trigger runs on deploy whenever the pin changes (see README "Paper Plane releases")
- **AuthStack** (eu-west-2): Cognito user pool, HTTP API Gateway (default stage throttled to 5 req/s, burst 10, lower than the others since login is open), Lambda handlers, JWT authoriser, CloudWatch alarms
- **RecipeStack** (eu-west-2): DynamoDB table, S3 image bucket, HTTP API Gateway (default stage throttled to 20 req/s, burst 40), Lambda handlers (CRUD, image upload, image resizer), JWT authoriser
- **ImagesStack** (eu-west-2): CloudFront distribution serving `images.akli.dev` from two origins: the recipe-images bucket under `recipes/*` and the site bucket under `blog/*`; origin 403s become 404s via an `errors/*` error page deployed to the recipe-images bucket
- **ApiStack** (eu-west-2): CloudFront distribution for api.akli.dev, routes to Pokedex, Auth, Recipe and Paper Plane APIs; caches the Paper Plane top list (`/paper-plane/entries`) for 30 s, everything else under `/paper-plane/*` uncached; caches the public recipe reads (`/recipes`, `/recipes/*`) for 60 s, keyed on Origin, with `/recipes/admin*` uncached and matched first; `/me/*` and `/auth/*` uncached
- **PokedexSiteStack**, **SandboxSiteStack**, **StorybookSiteStack**, **PaperPlaneSiteStack** (eu-west-2): instances of the reusable `AppSiteStack` (`lib/app-site-stack.ts`), each a CloudFront distribution serving one app's bucket root on its own subdomain (pokedex., sandbox., storybook., plane.akli.dev). New per-app subdomains follow this pattern

Cross-region references are enabled so the main stack can consume the certificate.

## Conventions

- Stacks live in `lib/` with descriptive names (`*-stack.ts`)
- Lambda handlers live in `functions/<service>/` with their Jest tests beside them. `pnpm build` (`functions/build.ts`) bundles each deployed function with esbuild into a deterministic zip in `functions/dist/` (Node 24, arm64); the CDK stacks still bundle from the same sources until the Terraform cutover
- CDK app entry point is `bin/akli-infrastructure.ts`
- Owner-run admin scripts live in `scripts/`, run with ts-node through a `pnpm` script, and are tested in `test/scripts/`
- All resources are tagged (Owner, CostCenter, Project, Environment, ManagedBy)
- IAM credentials are stored in Secrets Manager, never hardcoded
- Every HTTP API's default stage is throttled with `throttleDefaultStage` (`lib/utils.ts`), which also caps direct execute-api calls
- Use `--all` flag when running `cdk diff` (multi-stack app)
- Never run `cdk deploy`. The CDK stacks are frozen until the Terraform cutover deletes them (spec 0001)

## Deployment

- PRs run `cdk diff`, which should stay empty
- PRs also run the Terraform workflow (`.github/workflows/terraform.yml`): pnpm build, test and lint, then `terraform fmt`, `validate`, `tflint` (`.tflint.hcl`), `trivy config` (accepted findings in `.trivyignore`, each with a reason) and `terraform test` across `terraform/`, then a `terraform/prod` plan through the `akli-infrastructure-plan` role, posted as one PR comment that is updated on each push. Dependabot PRs skip the plan
- Nothing deploys on push to `main`. The CDK deploy job was removed after its last deploy (#318), and the Terraform apply on `main` lands with the cutover
- One IAM user, `cdk-github-actions`, with its credentials in Secrets Manager. CI now uses it only for `cdk diff`, and the cutover deletes it
- The app repos (`personal-website`, `pokedex`, `sand-box`, `akli-ui`, `paper-plane`) deploy through GitHub OIDC roles (`personal-website-deploy`, `pokedex-deploy`, `sandbox-deploy`, `storybook-deploy`, `paper-plane-deploy`), each trusting only its own repo on `main` and touching only its own bucket

## Agent skills

### Issue tracker

Issues are tracked in this repo's GitHub Issues via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
