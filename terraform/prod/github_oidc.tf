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
  # Each Deploy Role trusts one exact `sub` claim on main. The format is per
  # repo, not derivable from the name: akli-ui and paper-plane use the
  # ID-embedded one. Check with
  # `gh api repos/vandelay87/<repo>/actions/oidc/customization/sub`; never guess.
  deploy_roles = {
    personal-website = { name = "personal-website-deploy", description = "GitHub Actions OIDC deploy role for personal-website", sub = "repo:vandelay87/personal-website:ref:refs/heads/main" }
    pokedex          = { name = "pokedex-deploy", description = "GitHub Actions OIDC deploy role for pokedex", sub = "repo:vandelay87/pokedex:ref:refs/heads/main" }
    sandbox          = { name = "sandbox-deploy", description = "GitHub Actions OIDC deploy role for sand-box", sub = "repo:vandelay87/sand-box:ref:refs/heads/main" }
    storybook        = { name = "storybook-deploy", description = "GitHub Actions OIDC deploy role for storybook", sub = "repo:vandelay87@20014244/akli-ui@1343905357:ref:refs/heads/main" }
    plane            = { name = "paper-plane-deploy", description = "GitHub Actions OIDC deploy role for paper-plane", sub = "repo:vandelay87@20014244/paper-plane@1476562557:ref:refs/heads/main" }
  }

  # Until the cutover, each role reaches the CDK-made bucket its app deploys
  # to today. Tickets 6 (#312) and 7 (#313) point them at the new buckets.
  deploy_role_buckets = {
    personal-website = "akliinfrastructurestack-sitebucket397a1860-u4u1zcfchbgg"
    pokedex          = "akliinfrastructurestack-pokedexbuckete987f38f-ma87rpuh86j4"
    sandbox          = "akliinfrastructurestack-sandboxbucket298539ac-tm6oohrxtshh"
    storybook        = "akliinfrastructurestack-storybookbucket39cec964-ob6ykhuu70q6"
    plane            = "akliinfrastructurestack-paperplanebucketcc9a776a-mubehb2zomus"
  }

  # The distributions are adopted with their IDs, which the app repos hold as
  # AWS_CLOUDFRONT_DISTRIBUTION_ID. Site and App Site tickets replace these
  # with references.
  deploy_role_distribution_ids = {
    personal-website = "E26U1RZQEHCH13"
    pokedex          = "E1H0FBJL4UTT9M"
    sandbox          = "E1TVGFHZ9YFTYS"
    storybook        = "E1EIIN5OIXE9X"
    plane            = "E3QP66F5GW791M"
  }

  # personal-website also ships the SSR function's code (ticket 6 adopts it).
  ssr_function_name = "AkliInfrastructureStack-SsrFunctionD22C6F1E-4L5yOI8lhjIC"

  # CDK spread each role's grants over inline policies with generated names.
  # They keep those names until they are rescoped, so adoption changes nothing.
  deploy_role_policies = {
    "personal-website/default" = {
      app  = "personal-website"
      name = "PersonalWebsiteDeployRoleDefaultPolicy85F25905"
      statements = [
        local.deploy_role_bucket_statement["personal-website"],
        local.deploy_role_invalidation_statement["personal-website"],
        {
          Effect   = "Allow"
          Action   = ["lambda:GetFunction", "lambda:UpdateFunctionCode"]
          Resource = "arn:aws:lambda:eu-west-2:${local.account_id}:function:${local.ssr_function_name}"
        },
      ]
    }
    "pokedex/default"        = { app = "pokedex", name = "PokedexDeployRoleDefaultPolicyD73F05F3", statements = [local.deploy_role_bucket_statement["pokedex"]] }
    "pokedex/invalidation"   = { app = "pokedex", name = "PokedexDistributionInvalidationPolicyEECA43A8", statements = [local.deploy_role_invalidation_statement["pokedex"]] }
    "sandbox/default"        = { app = "sandbox", name = "SandboxDeployRoleDefaultPolicyB529FC77", statements = [local.deploy_role_bucket_statement["sandbox"]] }
    "sandbox/invalidation"   = { app = "sandbox", name = "SandboxDistributionInvalidationPolicyDE28FA28", statements = [local.deploy_role_invalidation_statement["sandbox"]] }
    "storybook/default"      = { app = "storybook", name = "StorybookDeployRoleDefaultPolicy0AD2E00B", statements = [local.deploy_role_bucket_statement["storybook"]] }
    "storybook/invalidation" = { app = "storybook", name = "StorybookDistributionInvalidationPolicy87C38F63", statements = [local.deploy_role_invalidation_statement["storybook"]] }
    "plane/default"          = { app = "plane", name = "PaperPlaneDeployRoleDefaultPolicy075B2F6A", statements = [local.deploy_role_bucket_statement["plane"]] }
    "plane/invalidation"     = { app = "plane", name = "PaperPlaneDistributionInvalidationPolicyE8BCFB34", statements = [local.deploy_role_invalidation_statement["plane"]] }
  }

  deploy_role_bucket_statement = {
    for app, bucket in local.deploy_role_buckets : app => {
      Effect   = "Allow"
      Action   = ["s3:DeleteObject", "s3:GetObject", "s3:ListBucket", "s3:PutObject"]
      Resource = ["arn:aws:s3:::${bucket}", "arn:aws:s3:::${bucket}/*"]
    }
  }

  deploy_role_invalidation_statement = {
    for app, id in local.deploy_role_distribution_ids : app => {
      Effect   = "Allow"
      Action   = "cloudfront:CreateInvalidation"
      Resource = "arn:aws:cloudfront::${local.account_id}:distribution/${id}"
    }
  }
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

  name = each.value.name
  role = aws_iam_role.deploy[each.value.app].name
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = each.value.statements
  })
}
