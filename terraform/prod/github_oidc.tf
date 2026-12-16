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

# personal-website's Deploy Role. The App Sites' roles live in the app-site
# module (app_sites.tf).
#
# The `sub` is the exact GitHub OIDC claim the role trusts on main. The format
# is per repo, not derivable from the name (akli-ui and paper-plane use the
# ID-embedded one). Check with
# `gh api repos/vandelay87/<repo>/actions/oidc/customization/sub`; never guess.
resource "aws_iam_role" "personal_website_deploy" {
  name        = "personal-website-deploy"
  description = "GitHub Actions OIDC deploy role for personal-website"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = "repo:vandelay87/personal-website:ref:refs/heads/main"
        }
      }
    }]
  })

  tags = { Project = "akli-website" }
}

# The site bucket, the site distribution and the SSR function's code.
resource "aws_iam_role_policy" "personal_website_deploy" {
  name = "deploy"
  role = aws_iam_role.personal_website_deploy.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:DeleteObject", "s3:GetObject", "s3:ListBucket", "s3:PutObject"]
        Resource = [local.site_bucket_arn, "${local.site_bucket_arn}/*"]
      },
      {
        Effect   = "Allow"
        Action   = "cloudfront:CreateInvalidation"
        Resource = aws_cloudfront_distribution.site.arn
      },
      {
        Effect   = "Allow"
        Action   = ["lambda:GetFunction", "lambda:UpdateFunctionCode"]
        Resource = aws_lambda_function.ssr.arn
      },
    ]
  })
}
