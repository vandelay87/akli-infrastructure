# Partial config: the bucket name carries the account ID, which stays out of
# the repo, so `terraform init` supplies it. The key must stay under `live/`:
# the plan role can write only `live/*.tflock`, so plan can't take the lock
# anywhere else.
terraform {
  backend "s3" {
    key          = "live/terraform.tfstate"
    region       = "eu-west-2"
    encrypt      = true
    use_lockfile = true
  }
}
