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
  # One entry per Deploy Role.
  #
  # - `sub`: the exact GitHub OIDC claim the role trusts on main. The format is
  #   per repo, not derivable from the name: akli-ui and paper-plane use the
  #   ID-embedded one. Check with
  #   `gh api repos/vandelay87/<repo>/actions/oidc/customization/sub`; never guess.
  # - `bucket` and `distribution_id`: until the cutover, the CDK-made bucket
  #   and the distribution the app deploys to today (the app repos hold them as
  #   AWS_S3_BUCKET_NAME and AWS_CLOUDFRONT_DISTRIBUTION_ID). Tickets 6 (#312)
  #   and 7 (#313) point them at the new buckets and adopted distributions.
  # - `policies`: CDK spread each role's grants over inline policies with
  #   generated names. They keep those names until they are rescoped, so
  #   adoption changes nothing. Each lists the grants it holds.
  deploy_roles = {
    personal-website = {
      name            = "personal-website-deploy"
      description     = "GitHub Actions OIDC deploy role for personal-website"
      sub             = "repo:vandelay87/personal-website:ref:refs/heads/main"
      bucket          = "akliinfrastructurestack-sitebucket397a1860-u4u1zcfchbgg"
      distribution_id = "E26U1RZQEHCH13"
      policies        = { PersonalWebsiteDeployRoleDefaultPolicy85F25905 = ["bucket", "invalidation", "ssr"] }
    }
    pokedex = {
      name            = "pokedex-deploy"
      description     = "GitHub Actions OIDC deploy role for pokedex"
      sub             = "repo:vandelay87/pokedex:ref:refs/heads/main"
      bucket          = "akliinfrastructurestack-pokedexbuckete987f38f-ma87rpuh86j4"
      distribution_id = "E1H0FBJL4UTT9M"
      policies = {
        PokedexDeployRoleDefaultPolicyD73F05F3        = ["bucket"]
        PokedexDistributionInvalidationPolicyEECA43A8 = ["invalidation"]
      }
    }
    sandbox = {
      name            = "sandbox-deploy"
      description     = "GitHub Actions OIDC deploy role for sand-box"
      sub             = "repo:vandelay87/sand-box:ref:refs/heads/main"
      bucket          = "akliinfrastructurestack-sandboxbucket298539ac-tm6oohrxtshh"
      distribution_id = "E1TVGFHZ9YFTYS"
      policies = {
        SandboxDeployRoleDefaultPolicyB529FC77        = ["bucket"]
        SandboxDistributionInvalidationPolicyDE28FA28 = ["invalidation"]
      }
    }
    storybook = {
      name            = "storybook-deploy"
      description     = "GitHub Actions OIDC deploy role for storybook"
      sub             = "repo:vandelay87@20014244/akli-ui@1343905357:ref:refs/heads/main"
      bucket          = "akliinfrastructurestack-storybookbucket39cec964-ob6ykhuu70q6"
      distribution_id = "E1EIIN5OIXE9X"
      policies = {
        StorybookDeployRoleDefaultPolicy0AD2E00B        = ["bucket"]
        StorybookDistributionInvalidationPolicy87C38F63 = ["invalidation"]
      }
    }
    plane = {
      name            = "paper-plane-deploy"
      description     = "GitHub Actions OIDC deploy role for paper-plane"
      sub             = "repo:vandelay87@20014244/paper-plane@1476562557:ref:refs/heads/main"
      bucket          = "akliinfrastructurestack-paperplanebucketcc9a776a-mubehb2zomus"
      distribution_id = "E3QP66F5GW791M"
      policies = {
        PaperPlaneDeployRoleDefaultPolicy075B2F6A        = ["bucket"]
        PaperPlaneDistributionInvalidationPolicyE8BCFB34 = ["invalidation"]
      }
    }
  }

  # personal-website also ships the SSR function's code (ticket 6 adopts it).
  ssr_function_arn = "arn:aws:lambda:${local.region}:${local.account_id}:function:AkliInfrastructureStack-SsrFunctionD22C6F1E-4L5yOI8lhjIC"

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
        Resource = local.ssr_function_arn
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
