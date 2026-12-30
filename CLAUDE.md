# akli-infrastructure

Terraform for akli.dev: the SSR site (streaming Lambda Function URL with S3 failover) on CloudFront, the per-app subdomains (App Sites), the Pokedex, Auth, Recipes and Paper Plane APIs, api.akli.dev, images.akli.dev, Route 53 and ACM. One AWS account, `eu-west-2`, with CloudFront certificates in `us-east-1`. `README.md` has the full picture.

## Specs

Before implementing any new feature, check `docs/specs/` for a relevant spec and `docs/adr/` for decisions that touch the area. If a spec exists, read it fully and follow it. Do not add features beyond what the spec describes.

## Stack

- Terraform (version pinned in `.terraform-version` and `required_version`), AWS provider 6.x (pinned in each `versions.tf`), a committed `.terraform.lock.hcl` in each root and module
- Lambda handlers in TypeScript, bundled with esbuild, tested with Jest. Tests import Jest's globals from `@jest/globals`, which types its matchers
- Oxlint (`oxlint.config.ts`, extending the `base`, `typeAware` and `jest` layers of `@akli-dev/oxlint-config`, so shared rule changes go in that package; `oxlint-tsgolint` runs the type-aware rules) + Oxfmt (`.oxfmtrc.json`, defaults plus `sortImports`; Terraform stays with `terraform fmt`). Scripts: `lint` (fails on warnings), `lint:fix`, `format`, `check:format`, `typecheck`. CI gates on `lint`, `check:format` and `typecheck` at zero errors and zero warnings
- Package manager: pnpm (do not use npm or yarn)

## Layout

- `terraform/bootstrap/`: the state bucket and CI's `akli-infrastructure-plan` and `akli-infrastructure-apply` OIDC roles. The owner applies it by hand; CI never does
- `terraform/prod/`: the only other root, all of akli.dev in one state. One file per service (`dns.tf`, `certificates.tf`, `github_oidc.tf`, `site.tf`, `app_sites.tf`, `images.tf`, `api.tf`, `pokedex.tf`, `auth.tf`, `recipes.tf`, `paper_plane.tf`); its README says what each holds
- `terraform/modules/`: `app-site`, `http-api` and `lambda-function`, each with `terraform test` suites
- `functions/<service>/`: Lambda handlers with their Jest tests beside them. `functions/build.ts` (`pnpm build`) writes one deterministic zip per function to `functions/dist/`, which `prod` reads
- `scripts/`: owner-run admin scripts, run with ts-node through a `pnpm` script and tested in `test/scripts/`

## Conventions

- One `prod` root and one state, no `terraform_remote_state` (ADR 0001). Add a module only where something repeats; otherwise use plain resources in the service's file
- New resources are named `<service>-<purpose>` (`auth-handler`, `recipes-image-resizer`, `api-default-cache`). Adopted resources keep their original names
- A new App Site is one entry in the `app_sites` map in `app_sites.tf`; its certificate comes from that entry
- Every function runs on `nodejs24.x` and `arm64`. Service functions go through the `lambda-function` module, with an explicit log group (30 days; 90 for Auth), and need an entry in `functions/build.ts`. The SSR function is the exception: plain resources in `site.tf`, code from personal-website
- Every HTTP API goes through the `http-api` module, which always throttles the default stage (20 req/s, burst 40; Auth 5, burst 10). That also caps direct execute-api calls
- Tags: the provider's `default_tags` set Owner, CostCenter, Environment and `ManagedBy=Terraform`. Each service file sets `Project`
- Tests assert behaviour someone would notice (a throttle, a header, a Deploy Role's reach), not every argument. They run against `mock_provider "aws"`, so they need no credentials
- Accepted `trivy` findings go in `.trivyignore`, each with its reason
- No account IDs in the repo: the state bucket name is passed to `terraform init` with `-backend-config`, and IDs are looked up with data sources
- Never `terraform apply` `prod` locally. Merge to `main` and CI applies it. Local `terraform plan` is fine
- Terraform ignores the SSR function's code, which personal-website ships

## Deployment

- `.github/workflows/terraform.yml` is the only workflow
- PRs: pnpm typecheck, build, test, test:contract (against DynamoDB Local), lint and check:format, then `terraform fmt -check`, `validate` and `test` over every root and module, `tflint` (`.tflint.hcl`) and `trivy config`, then a `terraform/prod` plan through the plan role, posted as one PR comment updated on each push. Dependabot PRs skip the plan
- Push to `main` (or `workflow_dispatch` from `main`): build, test, plan to a file and apply it through the apply role, with no approval step
- The app repos (`personal-website`, `pokedex`, `sand-box`, `akli-ui`, `paper-plane`) deploy through their Deploy Roles (`personal-website-deploy`, `pokedex-deploy`, `sandbox-deploy`, `storybook-deploy`, `paper-plane-deploy`), each trusting only its own repo on `main` and reaching only its own bucket and distribution. The `sub` claims for akli-ui and paper-plane are ID-embedded; never change them
- Bumping the `@akli-dev/paper-plane` pin in `package.json` rescores the leaderboard on the next apply (README, "Paper Plane releases")

## Agent skills

### Issue tracker

Issues are tracked in this repo's GitHub Issues via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
