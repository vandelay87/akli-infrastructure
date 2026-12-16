# Adopted: the role ARNs are variables in the app repos, so the roles and the
# provider they trust keep their identity.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]

  # GitHub can present either intermediate CA, so both stay listed.
  # https://github.blog/changelog/2023-06-27-github-actions-update-on-oidc-integration-with-aws/
  thumbprint_list = [
    "6938fd4d98bab03faadb97b34396831e3780aea1",
    "1c58a3a8518e8759bf075b76b750d4f2df264fcd",
  ]

  tags = { Project = "akli-website" }
}

locals {
  # One entry per Deploy Role outside the App Sites, whose roles the app-site
  # module owns (app_sites.tf).
  #
  # - `sub`: the exact GitHub OIDC claim the role trusts on main. The format is
  #   per repo, not derivable from the name: akli-ui and paper-plane use the
  #   ID-embedded one. Check with
  #   `gh api repos/vandelay87/<repo>/actions/oidc/customization/sub`; never guess.
  # - `bucket` and `distribution_id`: the bucket the app deploys to and the
  #   distribution it invalidates.
  # - `policies`: each policy's name and the grants it holds.
  deploy_roles = {
    personal-website = {
      name            = "personal-website-deploy"
      description     = "GitHub Actions OIDC deploy role for personal-website"
      sub             = "repo:vandelay87/personal-website:ref:refs/heads/main"
      bucket          = local.site_bucket_name
      distribution_id = aws_cloudfront_distribution.site.id
      policies        = { deploy = ["bucket", "invalidation", "ssr"] }
    }
  }

  deploy_role_grants = {
    for app, role in local.deploy_roles : app => {
      bucket = {
        Effect   = "Allow"
        Action   = ["s3:DeleteObject", "s3:GetObject", "s3:ListBucket", "s3:PutObject"]
        Resource = ["arn:aws:s3:::${role.bucket}", "arn:aws:s3:::${role.bucket}/*"]
      }
      invalidation = {
        Effect   = "Allow"
        Action   = "cloudfront:CreateInvalidation"
        Resource = "arn:aws:cloudfront::${local.account_id}:distribution/${role.distribution_id}"
      }
      ssr = {
        Effect   = "Allow"
        Action   = ["lambda:GetFunction", "lambda:UpdateFunctionCode"]
        Resource = aws_lambda_function.ssr.arn
      }
    }
  }

  deploy_role_policies = merge([
    for app, role in local.deploy_roles : {
      for name, grants in role.policies : name => {
        app        = app
        statements = [for g in grants : local.deploy_role_grants[app][g]]
      }
    }
  ]...)
}

resource "aws_iam_role" "deploy" {
  for_each = local.deploy_roles

  name        = each.value.name
  description = each.value.description
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = each.value.sub
        }
      }
    }]
  })

  tags = { Project = "akli-website" }
}

resource "aws_iam_role_policy" "deploy" {
  for_each = local.deploy_role_policies

  name = each.key
  role = aws_iam_role.deploy[each.value.app].name
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = each.value.statements
  })
}
