# bootstrap

The Terraform root that `prod` and CI stand on. It creates:

- **`akli-terraform-state-<account>`**: the state bucket for both roots. It is versioned, encrypted (SSE-S3), blocks all public access, and denies requests that don't use TLS. Locking uses native S3 lockfiles (`use_lockfile`), so there is no DynamoDB table.
- **`akli-infrastructure-plan`**: assumed by this repo's pull-request workflows through GitHub OIDC (`sub` = `repo:vandelay87/akli-infrastructure:pull_request`). It has `ReadOnlyAccess`, can read the `paper-plane/origin-verify` secret, and in the state bucket can write only `prod`'s lockfiles (`prod/*.tflock`). That means `prod` must keep its state under the `prod/` prefix.
- **`akli-infrastructure-apply`**: assumed on pushes to `main` (`sub` = `repo:vandelay87/akli-infrastructure:ref:refs/heads/main`). It has `AdministratorAccess`.

Both roles use the GitHub OIDC provider, which `prod` manages, so `bootstrap` looks it up rather than creating it.

The owner applies this root from a laptop. CI never applies it, because the roles it creates are the ones CI assumes.

Its state lives in the bucket it creates, under `bootstrap/terraform.tfstate`. The bucket name contains the account ID, which stays out of the repo, so every `terraform init` passes it with `-backend-config`.

## Prerequisites

- Terraform at the version in [`.terraform-version`](../../.terraform-version) (e.g. `tfenv install`).
- Admin credentials for the account in your shell (`aws login`).
- The GitHub OIDC provider and the `paper-plane/origin-verify` secret already in the account. `prod` manages both; this root only looks them up.

Run everything below from `terraform/bootstrap`.

## First apply: local state, then migrate into the bucket

The bucket doesn't exist yet, so the first apply runs on local state. A gitignored `backend_override.tf` switches the backend to `local` for that run.

1. Point the backend at local state and apply:

   ```sh
   printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
   terraform init
   terraform apply
   BUCKET=$(terraform output -raw state_bucket)
   ```

2. Remove the override and migrate the local state into the bucket. Answer `yes` when asked to copy the existing state:

   ```sh
   rm backend_override.tf
   terraform init -migrate-state -backend-config="bucket=$BUCKET"
   ```

3. Confirm that the state is remote and nothing drifted, then delete the local copies:

   ```sh
   terraform plan   # No changes.
   rm terraform.tfstate terraform.tfstate.backup
   ```

4. Save the role ARNs as repo variables for the Terraform CI workflows:

   ```sh
   gh variable set AWS_PLAN_ROLE_ARN  --repo vandelay87/akli-infrastructure --body "$(terraform output -raw plan_role_arn)"
   gh variable set AWS_APPLY_ROLE_ARN --repo vandelay87/akli-infrastructure --body "$(terraform output -raw apply_role_arn)"
   ```

## Later changes

```sh
terraform init -backend-config="bucket=akli-terraform-state-$(aws sts get-caller-identity --query Account --output text)"
terraform plan
terraform apply
```

## Tests

`terraform test` checks each role's trust policy and the plan role's reach against a mocked AWS provider, so it needs no credentials:

```sh
terraform init -backend=false
terraform test
```
