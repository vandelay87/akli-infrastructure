# prod

The Terraform root for all of akli.dev, in one state (spec [0001](../../docs/specs/0001-terraform-migration.md)). It builds on the modules in [`../modules`](../modules):

- **`lambda-function`**: a function from a built zip on `nodejs24.x` and `arm64`, its execution role with the inline policy passed in, and its log group (30-day retention by default).
- **`http-api`**: an HTTP API whose default stage is always throttled, its routes and Lambda integrations, and an optional JWT authoriser.
- **`app-site`**: an App Site: a hardened bucket, a distribution with OAC and SPA fallback, A/AAAA records, and the app's Deploy Role scoped to that bucket.

The `aws` provider defaults to `eu-west-2`. The `aws.us_east_1` alias carries the CloudFront certificates.

State lives in the bucket created by [`bootstrap`](../bootstrap), under `prod/terraform.tfstate`. Keep it under `prod/`, because the plan role can write only `prod/*.tflock`. The bucket name contains the account ID, so `terraform init` passes it in:

```sh
terraform init -backend-config="bucket=akli-terraform-state-$(aws sts get-caller-identity --query Account --output text)"
terraform plan
```

## Tests

Each module has `terraform test` suites against a mocked AWS provider, so they need no credentials:

```sh
cd ../modules/app-site   # or http-api, lambda-function
terraform init -backend=false
terraform test
```
