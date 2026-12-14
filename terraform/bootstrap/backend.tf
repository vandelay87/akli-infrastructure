# Partial config: the bucket name carries the account ID, which stays out of
# the repo, so `terraform init` supplies it. See README.md.
terraform {
  backend "s3" {
    key          = "bootstrap/terraform.tfstate"
    region       = "eu-west-2"
    encrypt      = true
    use_lockfile = true
  }
}
