# App Sites: one single-page app per subdomain, each from its own bucket
# (ADR 0003). Adding one is one entry here: its certificate and Deploy Role
# follow from it. The key is the subdomain and names the bucket
# (`akli-<key>-<account>`) and the Project tag (`akli-<key>`).
#
# Adopted: the four distributions (their IDs are GitHub variables in the app
# repos), their A/AAAA records and the Deploy Roles (their ARNs are too). The
# buckets, OACs and header policies are new.
locals {
  app_sites = {
    pokedex = {
      frame_option            = "DENY"
      deploy_role_name        = "pokedex-deploy"
      deploy_role_description = "GitHub Actions OIDC deploy role for pokedex"
      github_sub              = "repo:vandelay87/pokedex:ref:refs/heads/main"
    }
    sandbox = {
      frame_option            = "DENY"
      deploy_role_name        = "sandbox-deploy"
      deploy_role_description = "GitHub Actions OIDC deploy role for sand-box"
      github_sub              = "repo:vandelay87/sand-box:ref:refs/heads/main"
    }
    # Storybook's manager UI frames its own iframe.html (#255).
    storybook = {
      frame_option            = "SAMEORIGIN"
      deploy_role_name        = "storybook-deploy"
      deploy_role_description = "GitHub Actions OIDC deploy role for storybook"
      github_sub              = "repo:vandelay87@20014244/akli-ui@1343905357:ref:refs/heads/main"
    }
    plane = {
      frame_option            = "DENY"
      deploy_role_name        = "paper-plane-deploy"
      deploy_role_description = "GitHub Actions OIDC deploy role for paper-plane"
      github_sub              = "repo:vandelay87@20014244/paper-plane@1476562557:ref:refs/heads/main"
    }
  }
}

module "app_site" {
  source   = "../modules/app-site"
  for_each = local.app_sites

  name            = each.key
  bucket_name     = "akli-${each.key}-${local.account_id}"
  domain_name     = "${each.key}.${local.domain}"
  zone_id         = aws_route53_zone.akli_dev.zone_id
  certificate_arn = aws_acm_certificate.this[each.key].arn
  frame_option    = each.value.frame_option

  deploy_role_name         = each.value.deploy_role_name
  deploy_role_description  = each.value.deploy_role_description
  github_sub               = each.value.github_sub
  github_oidc_provider_arn = aws_iam_openid_connect_provider.github.arn

  tags = { Project = "akli-${each.key}" }
}

# #311 adopted the App Site Deploy Roles in github_oidc.tf; the module owns
# them now. Their CDK-named inline policies give way to the module's `deploy`
# policy, and CloudFormation deletes the old ones with their stacks.
moved {
  from = aws_iam_role.deploy["pokedex"]
  to   = module.app_site["pokedex"].aws_iam_role.deploy
}

moved {
  from = aws_iam_role.deploy["sandbox"]
  to   = module.app_site["sandbox"].aws_iam_role.deploy
}

moved {
  from = aws_iam_role.deploy["storybook"]
  to   = module.app_site["storybook"].aws_iam_role.deploy
}

moved {
  from = aws_iam_role.deploy["plane"]
  to   = module.app_site["plane"].aws_iam_role.deploy
}
