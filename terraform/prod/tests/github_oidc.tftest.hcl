mock_provider "aws" {
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "123456789012" }
  }

  override_data {
    target = data.aws_region.current
    values = { region = "eu-west-2" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
}

# Mock providers can't import, so every adopted resource is overridden instead.
override_resource {
  target          = aws_iam_openid_connect_provider.github
  override_during = plan
  values          = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
}

override_resource {
  target          = aws_route53_zone.akli_dev
  override_during = plan
  values          = { zone_id = "Z0000000000000" }
}

override_resource {
  target          = aws_route53_record.certificate_validation
  override_during = plan
}

override_resource {
  target          = aws_iam_role.deploy
  override_during = plan
}

override_resource {
  target          = aws_iam_role_policy.deploy
  override_during = plan
}

override_resource {
  target          = aws_acm_certificate.this["site"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "akli.dev", resource_record_name = "_akli.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_akli.acm-validations.aws." },
      { domain_name = "www.akli.dev", resource_record_name = "_www.www.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_www.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["api"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "api.akli.dev", resource_record_name = "_api.api.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_api.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["images"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "images.akli.dev", resource_record_name = "_images.images.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_images.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["pokedex"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "pokedex.akli.dev", resource_record_name = "_pokedex.pokedex.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_pokedex.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["sandbox"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "sandbox.akli.dev", resource_record_name = "_sandbox.sandbox.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_sandbox.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["storybook"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "storybook.akli.dev", resource_record_name = "_storybook.storybook.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_storybook.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["plane"]
  override_during = plan
  values = {
    domain_validation_options = [
      { domain_name = "plane.akli.dev", resource_record_name = "_plane.plane.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_plane.acm-validations.aws." },
    ]
  }
}

run "deploy_roles_trust_only_their_repos_main_branch" {
  command = plan

  # Carried over character for character from the CDK roles. akli-ui and
  # paper-plane use GitHub's ID-embedded sub format (#253, #284).
  assert {
    condition = {
      for app, role in aws_iam_role.deploy : app => [
        for s in jsondecode(role.assume_role_policy).Statement : {
          action    = s.Action
          federated = s.Principal.Federated
          condition = s.Condition
        }
      ]
      } == {
      for app, sub in {
        personal-website = "repo:vandelay87/personal-website:ref:refs/heads/main"
        pokedex          = "repo:vandelay87/pokedex:ref:refs/heads/main"
        sandbox          = "repo:vandelay87/sand-box:ref:refs/heads/main"
        storybook        = "repo:vandelay87@20014244/akli-ui@1343905357:ref:refs/heads/main"
        plane            = "repo:vandelay87@20014244/paper-plane@1476562557:ref:refs/heads/main"
        } : app => [{
          action    = "sts:AssumeRoleWithWebIdentity"
          federated = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
          condition = {
            StringEquals = {
              "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
              "token.actions.githubusercontent.com:sub" = sub
            }
          }
      }]
    }
    error_message = "Each Deploy Role must trust exactly today's sub claim for its repo on main, through the GitHub OIDC provider."
  }

  assert {
    condition = toset([for role in aws_iam_role.deploy : role.name]) == toset([
      "personal-website-deploy", "pokedex-deploy", "sandbox-deploy", "storybook-deploy", "paper-plane-deploy",
    ])
    error_message = "The five Deploy Roles keep their names: their ARNs are variables in the app repos."
  }
}

run "each_deploy_role_reaches_only_its_own_bucket" {
  command = plan

  # Spelled out here, not read from the config, so a swapped bucket fails.
  assert {
    condition = {
      for app, role in aws_iam_role.deploy : app => toset(flatten([
        for p in aws_iam_role_policy.deploy : [
          for s in jsondecode(p.policy).Statement : s.Resource if anytrue([for a in flatten([s.Action]) : startswith(a, "s3:")])
        ] if p.role == role.name
      ]))
      } == {
      for app, bucket in {
        personal-website = "akliinfrastructurestack-sitebucket397a1860-u4u1zcfchbgg"
        pokedex          = "akliinfrastructurestack-pokedexbuckete987f38f-ma87rpuh86j4"
        sandbox          = "akliinfrastructurestack-sandboxbucket298539ac-tm6oohrxtshh"
        storybook        = "akliinfrastructurestack-storybookbucket39cec964-ob6ykhuu70q6"
        plane            = "akliinfrastructurestack-paperplanebucketcc9a776a-mubehb2zomus"
      } : app => toset(["arn:aws:s3:::${bucket}", "arn:aws:s3:::${bucket}/*"])
    }
    error_message = "A Deploy Role's S3 access must name only its own bucket and that bucket's objects."
  }
}

run "only_personal_website_can_update_the_ssr_function" {
  command = plan

  assert {
    condition = toset(flatten([
      for p in aws_iam_role_policy.deploy : [
        for s in jsondecode(p.policy).Statement : p.role if anytrue([for a in flatten([s.Action]) : startswith(a, "lambda:")])
      ]
    ])) == toset(["personal-website-deploy"])
    error_message = "Only personal-website's Deploy Role may touch the SSR function."
  }
}
