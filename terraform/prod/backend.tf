# Partial config: the bucket name carries the account ID, which stays out of
# the repo, so `terraform init` supplies it. The key must stay under `prod/`:
# the plan role can write only `prod/*.tflock`, so plan can't take the lock
# anywhere else.
terraform {
  backend "s3" {
    key          = "prod/terraform.tfstate"
    region       = "eu-west-2"
    encrypt      = true
    use_lockfile = true
  }
}
