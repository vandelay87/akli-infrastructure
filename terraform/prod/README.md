# prod

The Terraform root for all of akli.dev, in one state (spec [0001](../../docs/specs/0001-terraform-migration.md)). It builds on the modules in [`../modules`](../modules):

- **`lambda-function`**: a function from a built zip on `nodejs24.x` and `arm64`, its execution role with the inline policy passed in, and its log group (30-day retention by default).
- **`http-api`**: an HTTP API whose default stage is always throttled, its routes and Lambda integrations, and an optional JWT authoriser.
- **`app-site`**: an App Site: a hardened bucket, a distribution with OAC and SPA fallback, A/AAAA records, and the app's Deploy Role scoped to that bucket.

The `aws` provider defaults to `eu-west-2`. The `aws.us_east_1` alias carries the CloudFront certificates.

## Adopted resources

Resources that hold data or are referenced from outside this repo are imported, not recreated. Their `import` blocks live in `imports.tf`, which looks the zone and certificate IDs up by name rather than committing them. The file goes once the cutover is done.

- **`dns.tf`**: the `akli.dev` hosted zone. Each service's records live beside the service.
- **`certificates.tf`**: the seven us-east-1 certificates (site with `www`, api, images, pokedex, sandbox, storybook, plane) and their DNS validation records, keyed by hostname.
- **`github_oidc.tf`**: the GitHub OIDC provider and the five Deploy Roles. Each role trusts one exact `sub` claim, carried over from CDK character for character. Until the new buckets exist, each role reaches the CDK bucket and distribution its app deploys to today (the names and IDs the app repos already hold as variables), through inline policies that keep their CDK names.

State lives in the bucket created by [`bootstrap`](../bootstrap), under `prod/terraform.tfstate`. Keep it under `prod/`, because the plan role can write only `prod/*.tflock`. The bucket name contains the account ID, so `terraform init` passes it in:

```sh
terraform init -backend-config="bucket=akli-terraform-state-$(aws sts get-caller-identity --query Account --output text)"
terraform plan
```

## Tests

The root's own suites in `tests/` check the wiring, such as each Deploy Role reaching only its own bucket. Mock providers can't import, so they override every adopted resource:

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
