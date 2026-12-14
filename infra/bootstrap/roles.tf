# GitHub OIDC roles for this repo's own Terraform CI. Each trusts one exact
# `sub` claim. The repo uses GitHub's default claim format; check it with
# `gh api repos/vandelay87/akli-infrastructure/actions/oidc/customization/sub`.
locals {
  github_sub_by_role = {
    plan  = "repo:${local.github_repo}:pull_request"
    apply = "repo:${local.github_repo}:ref:refs/heads/main"
  }

  github_assume_role_policy = {
    for role, sub in local.github_sub_by_role : role => jsonencode({
      Version = "2012-10-17"
      Statement = [{
        Effect    = "Allow"
        Action    = "sts:AssumeRoleWithWebIdentity"
        Principal = { Federated = data.aws_iam_openid_connect_provider.github.arn }
        Condition = {
          StringEquals = {
            "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
            "token.actions.githubusercontent.com:sub" = sub
          }
        }
      }]
    })
  }
}

resource "aws_iam_role" "plan" {
  name               = "akli-infrastructure-plan"
  description        = "Terraform plan on akli-infrastructure pull requests"
  assume_role_policy = local.github_assume_role_policy.plan
}

resource "aws_iam_role" "apply" {
  name               = "akli-infrastructure-apply"
  description        = "Terraform apply on akli-infrastructure main"
  assume_role_policy = local.github_assume_role_policy.apply
}

resource "aws_iam_role_policy_attachment" "plan_read_only" {
  role       = aws_iam_role.plan.name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# Plan takes the state lock, so it writes lockfiles, and nothing else. Only
# `live`'s lockfiles, so pull-request code can't touch bootstrap's lock. The
# origin secret is read because `live` resolves its value during plan.
resource "aws_iam_role_policy" "plan" {
  name = "terraform-plan"
  role = aws_iam_role.plan.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "LiveStateLockfiles"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:DeleteObject"]
        Resource = "${local.state_bucket_arn}/live/*.tflock"
      },
      {
        Sid      = "PaperPlaneOriginSecret"
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = local.origin_secret_arn
      },
    ]
  })
}

# Same reach as the cdk-github-actions user it replaces. Scoping it down is a
# separate initiative (spec 0001, Out of Scope).
resource "aws_iam_role_policy_attachment" "apply_admin" {
  role       = aws_iam_role.apply.name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}
