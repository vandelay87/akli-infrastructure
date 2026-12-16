# Terraform migration spec

This spec gathers every decision for moving akli.dev's infrastructure from AWS CDK to Terraform, and ends in the ordered list of build tickets. It came out of a grilling session and is the current copy: if this spec and a closed ticket disagree, this spec wins. Terms like **App Site** and **Deploy Role** are defined in [`GLOSSARY.md`](../../GLOSSARY.md). The reasoning behind the big calls is in [ADR 0001](../adr/0001-terraform-over-cdk.md).

Almost all of the work is in this repo. The app repos (`personal-website`, `pokedex`, `sand-box`, `akli-ui`, `paper-plane`) need no code changes, only one GitHub variable each, which the cutover sets.

## Problem Statement

akli.dev's infrastructure is 12 CDK stacks in two regions. A lot of it exists only to work around CDK itself:

- SSM-backed cross-region references for the us-east-1 certificates.
- Stack exports between stacks.
- Custom-resource helper Lambdas for seeding, bucket auto-delete, file deployment and deploy-time triggers.
- A `CDKToolkit` bootstrap stack.
- Docker bundling with pnpm workarounds just to get a Linux `sharp` binary.

CI deploys with a long-lived `AdministratorAccess` access key. The app repos moved off static keys long ago. Generated resource names (`akliinfrastructurestack-sitebucket…`) and stack-shaped boundaries leak into everything.

The owner wants the estate on Terraform, laid out the way Terraform does it best, with no CDK left behind: not in the repo, not in AWS, and not in CI.

## Solution

A single Terraform `prod` root manages all of akli.dev from one state. A small `bootstrap` root manages the state bucket and CI's own roles. Two kinds of resources get two treatments:

- **Adopted:** anything that holds data or is referenced from outside this repo is imported into Terraform and keeps running untouched.
- **Recreated:** everything internal is created fresh under clean names.

The cutover happens with no downtime. Terraform takes over first, the old CloudFront distributions are repointed at the new resources, and only then are the CDK stacks deleted. CloudFormation removes the old internals and leaves the adopted resources in place.

The Lambdas move to Node 24 on arm64 and are built by a plain esbuild script. CI authenticates through GitHub OIDC: it plans on pull requests and applies on `main`.

## User Stories

### Owner

1. As the owner, I want all of akli.dev's infrastructure defined in Terraform, so that I work with one plain dependency graph instead of stacks, exports and cross-region workarounds.
2. As the owner, I want no CDK left anywhere (files, dependencies, CI steps, AWS stacks, helper Lambdas, SSM parameters, IAM users), so that nobody has to wonder which tool owns what.
3. As the owner, I want the move to lose no data (users, recipes, leaderboard, Pokemon, images), so that the migration is invisible to anyone using the site.
4. As the owner, I want the move to cause no downtime on any hostname, so that I can run it whenever suits me.
5. As the owner, I want resource names that say what things are, with no generated hash suffixes, so that the AWS console reads like the code.
6. As the owner, I want adding an App Site to be one entry in a map, so that a new app subdomain stays as cheap as it is today.
7. As the owner, I want the cutover to be a guided script I run once, so that I don't have to keep a dozen ordered AWS steps in my head.

### CI and security

8. As the owner, I want CI to hold no long-lived AWS keys, so that nothing in GitHub can leak a credential that never expires.
9. As the owner, I want every pull request to show the Terraform plan as a comment, so that I can see exactly what a merge will change.
10. As the owner, I want Dependabot pull requests still checked (format, lint, tests) even though they can't plan, so that dependency bumps stay safe to merge.
11. As the owner, I want security misconfigurations flagged in CI, so that a public bucket or missing header is caught before it ships.
12. As the owner, I want the invariants the CDK tests guard (throttled API stages, security headers, Deploy Role scoping, cache rules) still enforced by tests, so that nothing regresses quietly.

### Runtime and cost

13. As the owner, I want every function on a supported Node runtime, so that I'm not running on an end-of-life one.
14. As the owner, I want functions on Graviton, so that compute costs less and `sharp` builds without Docker.
15. As the owner, I want function logs to expire, so that I'm not paying to keep logs forever.

### Paper Plane

16. As the owner, I want bumping the `@akli-dev/paper-plane` pin and applying to still rescore the leaderboard automatically, so that the release process in the README keeps working.

## Implementation Decisions

### Repo layout

```
terraform/
  bootstrap/            # own root; state bucket + Terraform CI roles; applied by the owner
  prod/                 # the only other root; one state for all of akli.dev
    versions.tf, providers.tf, backend.tf, locals.tf
    dns.tf, certificates.tf, github_oidc.tf, site.tf, app_sites.tf,
    images.tf, api.tf, pokedex.tf, auth.tf, recipes.tf, paper_plane.tf
    imports.tf          # import blocks; removed after the cutover
  modules/
    app-site/           # bucket + distribution + OAC + records + Deploy Role
    http-api/           # HTTP API + throttled default stage + routes + optional JWT authoriser
    lambda-function/    # function + role + log group, from a built zip
functions/              # Lambda handlers by service, built to functions/dist/*.zip
  pokedex/ auth/ recipes/ paper-plane/
scripts/                # owner-run scripts (moderation, cutover wizard)
test/                   # Jest handler and script tests
assets/errors/404.html  # images.akli.dev error page
```

- One `prod` root and one state, with no `terraform_remote_state` (see ADR 0001). Production is the only environment. If staging is ever wanted, it becomes a second root that calls the same modules, under its own spec.
- Modules exist only where something repeats: four App Sites, four HTTP APIs and many functions. Everything else is plain resources in the `prod` root's per-service files.
- Providers: `aws` defaults to `eu-west-2`, and an `aws.us_east_1` alias carries the CloudFront certificates. That replaces CDK's cross-region references.

### State and tooling

- An S3 backend with native lockfiles (`use_lockfile = true`) and no DynamoDB lock table. The state bucket has versioning, SSE, a full public-access block and TLS-only access.
- `bootstrap` creates the state bucket, so it starts on local state and then migrates itself into that same bucket under its own key.
- Terraform is pinned in `.terraform-version` and `required_version`. The AWS provider is pinned `~> 6.x`. `.terraform.lock.hcl` is committed with hashes for `darwin_arm64` and `linux_amd64`.
- Dependabot gains a `terraform` ecosystem entry for `terraform/prod`, `terraform/bootstrap` and `terraform/modules/*`, alongside npm and Actions.
- Tags: provider `default_tags` set `Owner=Akli`, `CostCenter=Website`, `Environment=production` and `ManagedBy=Terraform`. Each service file sets `Project` (`akli-website`, `pokedex`, `auth`, `recipes`, `paper-plane`, `akli-images`, `akli-api`, and `akli-<app>` for App Sites).

### Adopt or recreate

Adopted resources are brought in with `import` blocks and keep their identity. Everything else is created new.

| Adopted (imported)                                                                                   | Why                                                        |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Route 53 hosted zone `akli.dev` and its records                                                      | New zone = new nameservers                                 |
| ACM certificates (site, api, images, pokedex, sandbox, storybook, plane)                             | Bound to live distributions                                |
| DynamoDB `pokedex-pokemon`, `recipes`, `paper-plane-entries`, `paper-plane-rate-limits`              | Data                                                       |
| Cognito user pool `akli-auth-user-pool`, client `akli-auth-client`, groups `admin` and `contributor` | Users, passwords, client ID in frontends, group membership |
| S3 `akli-recipe-images-<account>-eu-west-2`                                                          | Data, and image URLs point into it                         |
| Secret holding the Paper Plane origin secret                                                         | Shared value between CloudFront and handler                |
| CloudFront distributions: site, api, images, and the four App Sites (7)                              | IDs are GitHub variables in app repos; no alias moves      |
| SSR function (configuration only)                                                                    | Name is a personal-website variable                        |
| GitHub OIDC provider and the 5 Deploy Roles                                                          | Role ARNs are app-repo variables                           |

Recreated under clean names:

- service functions and their roles
- HTTP APIs, routes, integrations and authorisers
- log groups
- CloudFront cache and origin-request policies, OACs and the CloudFront Function
- alarms
- the SSR function's role and Function URL permission

The site and App Site buckets are also recreated, as `akli-site-<account>` and `akli-<app>-<account>`. Each app repo's CI refills its own bucket, so nothing in them needs carrying over.

Naming convention for recreated resources is `<service>-<purpose>` (`auth-handler`, `recipes-image-resizer`, `paper-plane-rescore`, `api-default-cache`). It deliberately differs from the old `akli-*` names, so new and old exist side by side during the cutover without collisions.

### Functions

- Handlers move from `lambda/` to `functions/<service>/`, and their Jest tests move with them.
- `pnpm build` runs an esbuild script that writes one zip per function to `functions/dist/`. The zips are deterministic (fixed mtimes, sorted entries), so `source_code_hash` only changes when the code does.
- Every function runs on `nodejs24.x` and `arm64`. That includes SSR, where Terraform owns the runtime and architecture and personal-website owns the code.
- `sharp` (image resizer only) gets its `linux-arm64` binary through pnpm's `supportedArchitectures` in `pnpm-workspace.yaml` and ships inside that function's zip. There is no Docker, and the `JEST_WORKER_ID` bundling branch disappears.
- Handler behaviour doesn't change. None of them use callbacks, so Node 24's removal of callback handlers has no effect.
- `lambda-function` module: function, execution role with least-privilege inline policy passed in, and log group created explicitly with retention of 30 days (90 for Auth's two functions).
- **SSR function**: Terraform manages runtime, architecture, memory, timeout, role, the Function URL (`AWS_IAM`, `RESPONSE_STREAM`) and the CloudFront invoke permission. It ignores `filename`/`source_code_hash`, because personal-website ships the code with `aws lambda update-function-code`. The placeholder `ssr-handler.ts` is deleted.

### Services

These behave exactly as they do today. Only where each one is defined changes.

- **Site (`site.tf`)**: SSR origin group with S3 failover on 5xx, static-asset and `images/*` behaviours, security headers (HSTS 1 year with preload, `DENY` frame option, `nosniff`), and A/AAAA records for `akli.dev` and `www`. The background is in ADR 0002.
- **App Sites (`app_sites.tf`)**: `for_each` over pokedex, sandbox, storybook and plane (record name, app name and frame option, with Storybook set to `SAMEORIGIN`). SPA fallback is error responses (403/404 → `/index.html`, 200). The background is in ADR 0003.
- **Deploy Roles**: personal-website's lives in `github_oidc.tf` beside the OIDC provider, and each App Site's lives in its `app-site` module instance. Each trusts its repo's exact `sub` claim on `main`. akli-ui and paper-plane use the ID-embedded format, and the current values carry over exactly. Each role can touch only its own bucket. personal-website's role can also update and get the SSR function and invalidate the site distribution.
- **Pokedex, Auth, Recipes, Paper Plane**: each HTTP API's default stage is throttled through the `http-api` module (20 req/s with burst 40, except Auth at 5 with burst 10). Routes, JWT authorisers against the adopted pool and client, and Auth's three alarms carry over.
- **Images (`images.tf`)**: two origins (`recipes/*` from the recipe-images bucket, `blog/*` from the site bucket), the default-deny CloudFront Function, and `errors/404.html` deployed as an `aws_s3_object` from `assets/errors/404.html`, which replaces `BucketDeployment`.
- **API (`api.tf`)**: one distribution routes to the four HTTP APIs. `/paper-plane/entries` is cached for 30 s. `/recipes` and `/recipes/*` are cached for 60 s, keyed on Origin, with `/recipes/admin*` uncached and matched first. Everything else is uncached. The `X-Origin-Verify` header comes from the adopted origin secret.

### Paper Plane rescore

- The CDK Trigger is replaced by `aws_lambda_invocation` on the rescore function.
- Its `triggers` are keyed on the `@akli-dev/paper-plane` version read from `package.json` and on the rescore zip's hash, and it runs after the new leaderboard handler and table are in place. The first apply invokes it once, which is harmless because the rescore is idempotent.
- **There is no rollback.** If the rescore fails, the apply fails and the new handler stays live. The handler already rescores old-physics entries when it meets them, so results stay correct, and applying again finishes the job. The README's "Paper Plane releases" section is updated to say exactly this.

### Removed outright

- **Seeding:** the seed custom resources, `lambda/seed-*.ts` and their tests, `data/pokemon.json`, and the `akli/auth/admin-credentials` secret. If a reseed is ever needed, it becomes an owner script in `scripts/`.
- **CDK in the repo:** `cdk.json`, `cdk.context.json`, `cdk.out/`, `dist/`, `bin/`, `lib/`, the 10 CDK stack and policy test files plus `test/cdk-test-helpers.ts`, `aws-cdk`, `aws-cdk-lib`, `constructs`, the `cdk` script, the `bin` field in `package.json`, `.npmignore`, and the CDK entries in `.gitignore`.
- **CDK credentials:** the `cdk-github-actions` user and its key, the `CdkDefaultAccount`, `CdkDefaultRegion` and `cdk-github-actions-credentials` secrets, and the `CDK_AWS_ACCESS_KEY_ID` and `CDK_AWS_SECRET_ACCESS_KEY` GitHub secrets.
- **CI:** the post-deploy CloudFront invalidation step. personal-website invalidates on its own deploys.
- **In AWS:** every CDK stack, the `CDKToolkit` stack with its staging bucket and roles, the CDK helper Lambdas, the cross-region SSM parameters, the old buckets, and the log groups of the deleted functions.

### CI

- `bootstrap` creates two OIDC roles that trust only `vandelay87/akli-infrastructure`:
  - `akli-infrastructure-plan` (pull requests): `ReadOnlyAccess`, write access only to the state bucket's lockfiles, and `GetSecretValue` on the origin secret.
  - `akli-infrastructure-apply` (`refs/heads/main`): `AdministratorAccess`, the same reach as the CDK user it replaces.
- **Pull request job:** `pnpm install`, `pnpm build`, `pnpm test`, `pnpm lint`, then `terraform fmt -check -recursive`, `validate`, `tflint`, `trivy config terraform/` and `terraform test`. Then `terraform plan`, posted as a PR comment. The plan step is skipped for Dependabot, which can't assume roles.
- **Push to `main`:** build, then `terraform apply` with the saved plan's inputs and no manual approval. That is the same autonomy as today's `cdk deploy --require-approval never`.
- `workflow_dispatch` stays available for manual applies.

### Cutover (zero downtime)

The owner runs the cutover once, using `scripts/cutover.sh`, a wizard generated with the wizard skill. It starts with a reminder not to deploy from any app repo until it finishes. The phases are:

1. **Retain:** the last CDK deploy sets `RemovalPolicy.RETAIN` on every adopted resource and on the old buckets, so deleting a stack can never take one of them with it.
2. **Prepare:**
   - `terraform apply -target` the new buckets.
   - Copy each old bucket into its new one with `aws s3 sync`, excluding the stale `apps/pokedex/` and `apps/sand-box/` prefixes so they don't come along.
   - Re-upload the SSR function's current code with `--architectures arm64`.
3. **Take over:** a full `terraform apply`, which:
   - imports the adopted resources
   - creates the new internals
   - repoints the 7 adopted distributions at the new buckets, APIs, OACs and policies
   - rescopes the Deploy Roles to the new buckets
   - moves the SSR function to its new role and runtime

   The wizard then smoke-tests every hostname and API route.

4. **Repoint the apps:** `gh variable set AWS_S3_BUCKET_NAME` in the 5 app repos, then trigger one deploy of each and confirm it.
5. **Delete CDK:** delete the stacks in dependency order. CloudFormation removes the old functions, APIs, policies, helper Lambdas, SSM parameters, the CDK user and its secrets, and keeps everything that was retained. Then delete the `CDKToolkit` stack after emptying its bucket, the old buckets, the orphaned log groups and the CDK GitHub secrets.
6. **Prove it:** `terraform plan` shows no changes, and nothing in the account still carries an `aws:cloudformation:stack-name` tag from a CDK stack, except adopted resources that keep the tag only as a historical label.

Risks called out:

- The origin secret's value is stored in Terraform state. That's acceptable because the state bucket is private, encrypted and TLS-only.
- Between phases 3 and 5, the adopted resources are still listed in CloudFormation stacks. Nothing may run `cdk deploy` in that window, and the CDK deploy workflow is removed before phase 3.
- Deleting a stack whose exports are still imported fails. The wizard deletes consumers before producers: App Site, Images and API stacks first, then the services, then the site, then certificates.

### Documentation

- `README.md` and `CLAUDE.md` are rewritten for Terraform: layout, scripts, CI, conventions, and the "Paper Plane releases" rescore semantics. The `CLAUDE.md` pointer moves from `docs/prds/` to `docs/specs/`.
- `docs/prds/` is deleted. The rationale still worth keeping now lives in ADRs 0002 and 0003, and the shipped feature detail lives in the handlers and their tests.

## Testing Decisions

### What makes a good test here

A test asserts behaviour someone would notice if it broke: a route that's no longer throttled, a header that's missing, a Deploy Role that can reach another app's bucket. It doesn't snapshot whole resources or restate every argument.

### Seams

- **Handlers:** the existing Jest tests move with the handlers and keep running unchanged against `aws-sdk-client-mock`.
- **Modules:** `terraform test` uses `mock_provider "aws"`, so it needs no credentials and runs on every pull request.
  - `app-site`: the bucket blocks public access and enforces TLS; the distribution has error-response SPA fallback; the frame option is configurable; the Deploy Role's policy names only its own bucket.
  - `http-api`: the default stage is always throttled with the given rate and burst; routes with `authorizer = jwt` attach the authoriser.
  - `lambda-function`: arm64 and `nodejs24.x`; the log group's name matches the function and has the requested retention.
- **Root wiring:** `terraform test` on `terraform/prod`, with mocks, checks the cache rules on api.akli.dev (TTLs, Origin key, `/recipes/admin*` ordered first) and the security headers on the site.
- **Static checks:** `fmt`, `validate`, `tflint` with the AWS ruleset, and `trivy config`. Any accepted trivy findings are listed with a reason in `.trivyignore`.
- **Build:** a Jest test on the esbuild script checks that every zip contains a `handler` export and that `sharp`'s `linux-arm64` binary is inside the resizer zip.
- **Cutover:** checked live by the wizard's smoke tests and by an empty plan at the end, not by unit tests.

## Out of Scope

- Scoping the apply role below `AdministratorAccess`. This was a standing non-goal before the migration and stays a separate initiative.
- A staging environment.
- Any change to API contracts, caching behaviour, throttles or site behaviour.
- Changes to the app repos beyond the one bucket-name variable.
- Redirects or behaviour changes on any hostname.
- Moving to OpenTofu or HCP Terraform.

## Further Notes

- The GitHub `sub` claims for akli-ui and paper-plane are ID-embedded and were verified against real tokens (#253, #284). Carry them over character for character.
- Between merging the first Terraform tickets and the cutover, the CDK still deploys from `main`. Terraform code under `terraform/` and the move of handlers into `functions/` must leave the CDK app working until ticket 13 runs. Ticket 2 points the CDK entry paths at the new handler locations.

## Build tickets

Planning issue: [#306](https://github.com/vandelay87/akli-infrastructure/issues/306).

| #   | Ticket                                                                                                                                                            | Repo                | Blocked by |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ---------- |
| 1   | [Bootstrap root: state bucket and Terraform plan/apply OIDC roles](https://github.com/vandelay87/akli-infrastructure/issues/307)                                  | akli-infrastructure | Nothing    |
| 2   | [Move handlers to `functions/` with an esbuild arm64 zip build (sharp without Docker)](https://github.com/vandelay87/akli-infrastructure/issues/308)              | akli-infrastructure | Nothing    |
| 3   | [Terraform CI: checks on every PR, plan comment via the plan role, Dependabot for Terraform](https://github.com/vandelay87/akli-infrastructure/issues/309)        | akli-infrastructure | 1          |
| 4   | [`prod` root skeleton and the `lambda-function`, `http-api` and `app-site` modules with tests](https://github.com/vandelay87/akli-infrastructure/issues/310)      | akli-infrastructure | 1          |
| 5   | [DNS, certificates, GitHub OIDC provider and Deploy Roles (adopted)](https://github.com/vandelay87/akli-infrastructure/issues/311)                                | akli-infrastructure | 4          |
| 6   | [Main site: new site bucket, SSR function on Node 24 arm64, site distribution (adopted)](https://github.com/vandelay87/akli-infrastructure/issues/312)            | akli-infrastructure | 2, 5       |
| 7   | [App Sites for pokedex, sandbox, storybook and plane](https://github.com/vandelay87/akli-infrastructure/issues/313)                                               | akli-infrastructure | 5          |
| 8   | [Pokedex and Auth services](https://github.com/vandelay87/akli-infrastructure/issues/314)                                                                         | akli-infrastructure | 2, 4       |
| 9   | [Recipes service and images.akli.dev](https://github.com/vandelay87/akli-infrastructure/issues/315)                                                               | akli-infrastructure | 6, 8       |
| 10  | [Paper Plane service with rescore on apply](https://github.com/vandelay87/akli-infrastructure/issues/316)                                                         | akli-infrastructure | 2, 4       |
| 11  | [api.akli.dev distribution and cache rules (adopted)](https://github.com/vandelay87/akli-infrastructure/issues/317)                                               | akli-infrastructure | 8, 9, 10   |
| 12  | [Last CDK deploy: retain every adopted resource and old bucket; remove the CDK deploy job](https://github.com/vandelay87/akli-infrastructure/issues/318)          | akli-infrastructure | 3, 11      |
| 13  | [Cutover wizard, and the owner runs it](https://github.com/vandelay87/akli-infrastructure/issues/319)                                                             | akli-infrastructure | 7, 12      |
| 14  | [Remove CDK from the repo, apply on `main` in CI, README and CLAUDE.md rewrite, drop import blocks](https://github.com/vandelay87/akli-infrastructure/issues/320) | akli-infrastructure | 13         |
