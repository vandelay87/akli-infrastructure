data "aws_caller_identity" "current" {}

# Created by the CDK stack today; `prod` adopts it in a later ticket.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

locals {
  account_id  = data.aws_caller_identity.current.account_id
  github_repo = "vandelay87/akli-infrastructure"

  state_bucket     = "akli-terraform-state-${local.account_id}"
  state_bucket_arn = "arn:aws:s3:::${local.state_bucket}"

  # Created by the Paper Plane CDK stack; Secrets Manager appends a 6-character suffix.
  origin_secret_arn = "arn:aws:secretsmanager:eu-west-2:${local.account_id}:secret:paper-plane/origin-verify-??????"
}
