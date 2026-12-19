mock_provider "aws" {
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "123456789012" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
}

# Mocked values for the adopted resources, so the plan knows the IDs and ARNs
# the assertions read.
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
  target          = aws_iam_role.personal_website_deploy
  override_during = plan
}

override_resource {
  target          = aws_lambda_function.ssr
  override_during = plan
  values          = { arn = "arn:aws:lambda:eu-west-2:123456789012:function:AkliInfrastructureStack-SsrFunctionD22C6F1E-4L5yOI8lhjIC" }
}

override_resource {
  target          = aws_lambda_function_url.ssr
  override_during = plan
  values          = { function_url = "https://ssr123.lambda-url.eu-west-2.on.aws/" }
}

override_resource {
  target          = aws_cloudwatch_log_group.ssr
  override_during = plan
}

override_resource {
  target          = aws_cloudfront_distribution.site
  override_during = plan
  values = {
    id             = "ESITE"
    arn            = "arn:aws:cloudfront::123456789012:distribution/ESITE"
    domain_name    = "dsite.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

override_resource {
  target          = aws_route53_record.site
  override_during = plan
}

# App Sites: the distributions, their records and the Deploy Roles. A
# for_each module's resources are overridden one instance at a time.
override_resource {
  target          = module.app_site["pokedex"].aws_cloudfront_distribution.this
  override_during = plan
  values = {
    arn            = "arn:aws:cloudfront::123456789012:distribution/EPOKEDEX"
    domain_name    = "dpokedex.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

# New resources the adopted distribution references.
override_resource {
  target          = module.app_site["pokedex"].aws_s3_bucket.this
  override_during = plan
  values          = { bucket_regional_domain_name = "akli-pokedex-123456789012.s3.eu-west-2.amazonaws.com" }
}

override_resource {
  target          = module.app_site["pokedex"].aws_cloudfront_origin_access_control.this
  override_during = plan
  values          = { id = "OAC-POKEDEX" }
}

override_resource {
  target          = module.app_site["pokedex"].aws_cloudfront_response_headers_policy.this
  override_during = plan
  values          = { id = "HEADERS-POKEDEX" }
}

override_resource {
  target          = module.app_site["pokedex"].aws_route53_record.this
  override_during = plan
}

override_resource {
  target          = module.app_site["pokedex"].aws_iam_role.deploy
  override_during = plan
}

override_resource {
  target          = module.app_site["sandbox"].aws_cloudfront_distribution.this
  override_during = plan
  values = {
    arn            = "arn:aws:cloudfront::123456789012:distribution/ESANDBOX"
    domain_name    = "dsandbox.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

# New resources the adopted distribution references.
override_resource {
  target          = module.app_site["sandbox"].aws_s3_bucket.this
  override_during = plan
  values          = { bucket_regional_domain_name = "akli-sandbox-123456789012.s3.eu-west-2.amazonaws.com" }
}

override_resource {
  target          = module.app_site["sandbox"].aws_cloudfront_origin_access_control.this
  override_during = plan
  values          = { id = "OAC-SANDBOX" }
}

override_resource {
  target          = module.app_site["sandbox"].aws_cloudfront_response_headers_policy.this
  override_during = plan
  values          = { id = "HEADERS-SANDBOX" }
}

override_resource {
  target          = module.app_site["sandbox"].aws_route53_record.this
  override_during = plan
}

override_resource {
  target          = module.app_site["sandbox"].aws_iam_role.deploy
  override_during = plan
}

override_resource {
  target          = module.app_site["storybook"].aws_cloudfront_distribution.this
  override_during = plan
  values = {
    arn            = "arn:aws:cloudfront::123456789012:distribution/ESTORYBOOK"
    domain_name    = "dstorybook.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

# New resources the adopted distribution references.
override_resource {
  target          = module.app_site["storybook"].aws_s3_bucket.this
  override_during = plan
  values          = { bucket_regional_domain_name = "akli-storybook-123456789012.s3.eu-west-2.amazonaws.com" }
}

override_resource {
  target          = module.app_site["storybook"].aws_cloudfront_origin_access_control.this
  override_during = plan
  values          = { id = "OAC-STORYBOOK" }
}

override_resource {
  target          = module.app_site["storybook"].aws_cloudfront_response_headers_policy.this
  override_during = plan
  values          = { id = "HEADERS-STORYBOOK" }
}

override_resource {
  target          = module.app_site["storybook"].aws_route53_record.this
  override_during = plan
}

override_resource {
  target          = module.app_site["storybook"].aws_iam_role.deploy
  override_during = plan
}

override_resource {
  target          = module.app_site["plane"].aws_cloudfront_distribution.this
  override_during = plan
  values = {
    arn            = "arn:aws:cloudfront::123456789012:distribution/EPLANE"
    domain_name    = "dplane.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

# New resources the adopted distribution references.
override_resource {
  target          = module.app_site["plane"].aws_s3_bucket.this
  override_during = plan
  values          = { bucket_regional_domain_name = "akli-plane-123456789012.s3.eu-west-2.amazonaws.com" }
}

override_resource {
  target          = module.app_site["plane"].aws_cloudfront_origin_access_control.this
  override_during = plan
  values          = { id = "OAC-PLANE" }
}

override_resource {
  target          = module.app_site["plane"].aws_cloudfront_response_headers_policy.this
  override_during = plan
  values          = { id = "HEADERS-PLANE" }
}

override_resource {
  target          = module.app_site["plane"].aws_route53_record.this
  override_during = plan
}

override_resource {
  target          = module.app_site["plane"].aws_iam_role.deploy
  override_during = plan
}

# New resources that an adopted one references, or whose IDs the assertions
# compare: a mocked import fails on unknown values, and the IDs must be known
# at plan time to tell the resources apart.
override_resource {
  target          = aws_iam_role.ssr
  override_during = plan
  values          = { arn = "arn:aws:iam::123456789012:role/site-ssr" }
}

override_resource {
  target          = aws_s3_bucket.site
  override_during = plan
  values          = { bucket_regional_domain_name = "akli-site-123456789012.s3.eu-west-2.amazonaws.com" }
}

override_resource {
  target          = aws_cloudfront_origin_access_control.site_bucket
  override_during = plan
  values          = { id = "OAC-BUCKET" }
}

override_resource {
  target          = aws_cloudfront_origin_access_control.ssr
  override_during = plan
  values          = { id = "OAC-SSR" }
}

override_resource {
  target          = aws_cloudfront_response_headers_policy.site
  override_during = plan
  values          = { id = "HEADERS-SITE" }
}

override_resource {
  target          = aws_cloudfront_cache_policy.ssr
  override_during = plan
  values          = { id = "CACHE-SSR" }
}

override_resource {
  target          = aws_cloudfront_cache_policy.images
  override_during = plan
  values          = { id = "CACHE-IMAGES" }
}

override_resource {
  target          = aws_iam_role_policy.personal_website_deploy
  override_during = plan
}

override_resource {
  target          = aws_acm_certificate.this["site"]
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/site"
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
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/api"
    domain_validation_options = [
      { domain_name = "api.akli.dev", resource_record_name = "_api.api.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_api.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["images"]
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/images"
    domain_validation_options = [
      { domain_name = "images.akli.dev", resource_record_name = "_images.images.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_images.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["pokedex"]
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/pokedex"
    domain_validation_options = [
      { domain_name = "pokedex.akli.dev", resource_record_name = "_pokedex.pokedex.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_pokedex.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["sandbox"]
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/sandbox"
    domain_validation_options = [
      { domain_name = "sandbox.akli.dev", resource_record_name = "_sandbox.sandbox.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_sandbox.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["storybook"]
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/storybook"
    domain_validation_options = [
      { domain_name = "storybook.akli.dev", resource_record_name = "_storybook.storybook.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_storybook.acm-validations.aws." },
    ]
  }
}

override_resource {
  target          = aws_acm_certificate.this["plane"]
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:123456789012:certificate/plane"
    domain_validation_options = [
      { domain_name = "plane.akli.dev", resource_record_name = "_plane.plane.akli.dev.", resource_record_type = "CNAME", resource_record_value = "_plane.acm-validations.aws." },
    ]
  }
}

# Pokedex and Auth: the adopted table, user pool, client and groups.
override_resource {
  target          = aws_dynamodb_table.pokedex_pokemon
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:eu-west-2:123456789012:table/pokedex-pokemon" }
}

override_resource {
  target          = aws_cognito_user_pool.auth
  override_during = plan
  values = {
    id       = "eu-west-2_example"
    arn      = "arn:aws:cognito-idp:eu-west-2:123456789012:userpool/eu-west-2_example"
    endpoint = "cognito-idp.eu-west-2.amazonaws.com/eu-west-2_example"
  }
}

override_resource {
  target          = aws_cognito_user_pool_client.auth
  override_during = plan
  values          = { id = "exampleclientid" }
}

override_resource {
  target          = aws_cognito_user_group.auth
  override_during = plan
}

# Recipes and images.akli.dev: the adopted table, bucket (and its
# configuration), distribution and records, plus the new resources the
# distribution and the bucket notification reference.
override_resource {
  target          = aws_dynamodb_table.recipes
  override_during = plan
  values = {
    arn        = "arn:aws:dynamodb:eu-west-2:123456789012:table/recipes"
    stream_arn = "arn:aws:dynamodb:eu-west-2:123456789012:table/recipes/stream/2026-12-19T00:00:00.000"
  }
}

override_resource {
  target          = aws_s3_bucket.recipe_images
  override_during = plan
  values = {
    id                          = "akli-recipe-images-123456789012-eu-west-2"
    arn                         = "arn:aws:s3:::akli-recipe-images-123456789012-eu-west-2"
    bucket_regional_domain_name = "akli-recipe-images-123456789012-eu-west-2.s3.eu-west-2.amazonaws.com"
  }
}

override_resource {
  target          = aws_s3_bucket_public_access_block.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_s3_bucket_ownership_controls.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_s3_bucket_server_side_encryption_configuration.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_s3_bucket_lifecycle_configuration.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_s3_bucket_cors_configuration.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_s3_bucket_policy.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_s3_bucket_notification.recipe_images
  override_during = plan
}

override_resource {
  target          = aws_cloudfront_distribution.images
  override_during = plan
  values = {
    arn            = "arn:aws:cloudfront::123456789012:distribution/EIMAGES"
    domain_name    = "dimages.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

override_resource {
  target          = module.recipes_image_resizer.aws_lambda_function.this
  override_during = plan
  values          = { arn = "arn:aws:lambda:eu-west-2:123456789012:function:recipes-image-resizer" }
}

override_resource {
  target          = aws_sqs_queue.recipes_image_cleanup_failures
  override_during = plan
  values          = { arn = "arn:aws:sqs:eu-west-2:123456789012:recipes-image-cleanup-failures" }
}

override_resource {
  target          = aws_route53_record.images
  override_during = plan
}

override_resource {
  target          = aws_cloudfront_origin_access_control.images_recipe_images
  override_during = plan
  values          = { id = "OAC-IMAGES-RECIPES" }
}

override_resource {
  target          = aws_cloudfront_origin_access_control.images_site
  override_during = plan
  values          = { id = "OAC-IMAGES-SITE" }
}

override_resource {
  target          = aws_cloudfront_function.images_default_deny
  override_during = plan
  values          = { arn = "arn:aws:cloudfront::123456789012:function/images-default-deny" }
}

override_resource {
  target          = aws_cloudfront_cache_policy.images_distribution
  override_during = plan
  values          = { id = "CACHE-IMAGES-HOST" }
}

override_resource {
  target          = aws_cloudfront_response_headers_policy.images
  override_during = plan
  values          = { id = "HEADERS-IMAGES" }
}

# Paper Plane: the adopted tables and secret.
override_resource {
  target          = aws_dynamodb_table.paper_plane_entries
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:eu-west-2:123456789012:table/paper-plane-entries" }
}

override_resource {
  target          = aws_dynamodb_table.paper_plane_rate_limits
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:eu-west-2:123456789012:table/paper-plane-rate-limits" }
}

override_resource {
  target          = aws_secretsmanager_secret.paper_plane_origin
  override_during = plan
  values          = { arn = "arn:aws:secretsmanager:eu-west-2:123456789012:secret:paper-plane/origin-verify-AbCdEf" }
}

# api.akli.dev: the adopted distribution and A record, the four HTTP APIs it
# routes to, the policies it creates and the origin secret's value.
override_resource {
  target          = aws_cloudfront_distribution.api
  override_during = plan
  values = {
    domain_name    = "dapi.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

override_resource {
  target          = aws_route53_record.api
  override_during = plan
}

override_resource {
  target          = module.pokedex_api.aws_apigatewayv2_api.this
  override_during = plan
  values = {
    api_endpoint  = "https://pokedex.execute-api.eu-west-2.amazonaws.com"
    execution_arn = "arn:aws:execute-api:eu-west-2:123456789012:pokedex"
  }
}

override_resource {
  target          = module.auth_api.aws_apigatewayv2_api.this
  override_during = plan
  values = {
    api_endpoint  = "https://auth.execute-api.eu-west-2.amazonaws.com"
    execution_arn = "arn:aws:execute-api:eu-west-2:123456789012:auth"
  }
}

override_resource {
  target          = module.recipes_api.aws_apigatewayv2_api.this
  override_during = plan
  values = {
    api_endpoint  = "https://recipes.execute-api.eu-west-2.amazonaws.com"
    execution_arn = "arn:aws:execute-api:eu-west-2:123456789012:recipes"
  }
}

override_resource {
  target          = module.paper_plane_api.aws_apigatewayv2_api.this
  override_during = plan
  values = {
    api_endpoint  = "https://paperplane.execute-api.eu-west-2.amazonaws.com"
    execution_arn = "arn:aws:execute-api:eu-west-2:123456789012:paperplane"
  }
}

override_resource {
  target          = aws_cloudfront_cache_policy.api_pokedex
  override_during = plan
  values          = { id = "CACHE-API-DEFAULT" }
}

override_resource {
  target          = aws_cloudfront_cache_policy.api_paper_plane_entries
  override_during = plan
  values          = { id = "CACHE-API-PAPER-PLANE-ENTRIES" }
}

override_resource {
  target          = aws_cloudfront_cache_policy.api_recipes_read
  override_during = plan
  values          = { id = "CACHE-API-RECIPES-READ" }
}

override_resource {
  target          = aws_cloudfront_origin_request_policy.api_query_strings
  override_during = plan
  values          = { id = "ORIGIN-API-QUERY-STRINGS" }
}

override_resource {
  target          = aws_cloudfront_response_headers_policy.api
  override_during = plan
  values          = { id = "HEADERS-API" }
}

override_data {
  target = data.aws_secretsmanager_secret_version.paper_plane_origin
  values = { secret_string = "origin-secret-value" }
}

run "deploy_roles_trust_only_their_repos_main_branch" {
  command = plan

  # Carried over character for character from the original roles. akli-ui and
  # paper-plane use GitHub's ID-embedded sub format (#253, #284).
  assert {
    condition = {
      for app, trust in merge(
        { personal-website = aws_iam_role.personal_website_deploy.assume_role_policy },
        { for app, site in module.app_site : app => site.deploy_role.assume_role_policy },
        ) : app => [
        for s in jsondecode(trust).Statement : {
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
    condition = toset(concat(
      [aws_iam_role.personal_website_deploy.name],
      [for site in module.app_site : site.deploy_role.name],
      )) == toset([
      "personal-website-deploy", "pokedex-deploy", "sandbox-deploy", "storybook-deploy", "paper-plane-deploy",
    ])
    error_message = "The five Deploy Roles keep their names: their ARNs are variables in the app repos."
  }
}

run "each_deploy_role_reaches_only_its_own_bucket" {
  command = plan

  # Spelled out here, not read from the config, so a swapped bucket fails.
  assert {
    condition = merge(
      {
        personal-website = toset(flatten([
          for s in jsondecode(aws_iam_role_policy.personal_website_deploy.policy).Statement : s.Resource if anytrue([for a in flatten([s.Action]) : startswith(a, "s3:")])
        ]))
      },
      {
        for app, site in module.app_site : app => toset(flatten([
          for s in jsondecode(site.deploy_role.policy).Statement : s.Resource if anytrue([for a in flatten([s.Action]) : startswith(a, "s3:")])
        ]))
      },
      ) == {
      for app, bucket in {
        personal-website = "akli-site-123456789012"
        pokedex          = "akli-pokedex-123456789012"
        sandbox          = "akli-sandbox-123456789012"
        storybook        = "akli-storybook-123456789012"
        plane            = "akli-plane-123456789012"
      } : app => toset(["arn:aws:s3:::${bucket}", "arn:aws:s3:::${bucket}/*"])
    }
    error_message = "A Deploy Role's S3 access must name only its own bucket and that bucket's objects."
  }
}

run "only_personal_website_can_update_the_ssr_function" {
  command = plan

  assert {
    condition     = strcontains(aws_iam_role_policy.personal_website_deploy.policy, "lambda:UpdateFunctionCode")
    error_message = "personal-website's Deploy Role must be able to ship the SSR function's code."
  }

  assert {
    condition = alltrue([
      for site in module.app_site : !strcontains(site.deploy_role.policy, "lambda:")
    ])
    error_message = "No App Site's Deploy Role may touch the SSR function."
  }
}

run "personal_website_reaches_only_the_site_distribution_and_ssr_function" {
  command = plan

  assert {
    condition = toset(flatten([
      for s in jsondecode(aws_iam_role_policy.personal_website_deploy.policy).Statement : s.Resource if s.Action == "cloudfront:CreateInvalidation"
    ])) == toset(["arn:aws:cloudfront::123456789012:distribution/ESITE"])
    error_message = "personal-website's Deploy Role must invalidate the site distribution and nothing else."
  }

  assert {
    condition = toset(flatten([
      for s in jsondecode(aws_iam_role_policy.personal_website_deploy.policy).Statement : s.Resource if anytrue([for a in flatten([s.Action]) : startswith(a, "lambda:")])
    ])) == toset(["arn:aws:lambda:eu-west-2:123456789012:function:AkliInfrastructureStack-SsrFunctionD22C6F1E-4L5yOI8lhjIC"])
    error_message = "The Lambda grant must name the SSR function only."
  }
}

# --- Site (ADR 0002) ---

run "site_sends_security_headers_on_every_behaviour" {
  command = plan

  assert {
    condition = [for h in aws_cloudfront_response_headers_policy.site.security_headers_config : {
      hsts = [for s in h.strict_transport_security : {
        max_age = s.access_control_max_age_sec, subdomains = s.include_subdomains, preload = s.preload, override = s.override
      }]
      frame    = [for f in h.frame_options : { option = f.frame_option, override = f.override }]
      nosniff  = [for c in h.content_type_options : c.override]
      referrer = [for r in h.referrer_policy : r.referrer_policy]
      }] == [{
      hsts     = [{ max_age = 31536000, subdomains = true, preload = true, override = true }]
      frame    = [{ option = "DENY", override = true }]
      nosniff  = [true]
      referrer = ["strict-origin-when-cross-origin"]
    }]
    error_message = "The site must send HSTS (1 year, subdomains, preload), X-Frame-Options DENY, nosniff and strict-origin-when-cross-origin."
  }

  assert {
    condition = toset(concat(
      [for b in aws_cloudfront_distribution.site.default_cache_behavior : b.response_headers_policy_id],
      [for b in aws_cloudfront_distribution.site.ordered_cache_behavior : b.response_headers_policy_id],
    )) == toset(["HEADERS-SITE"])
    error_message = "Every behaviour, rendered or static, must carry the security headers."
  }
}

run "rendered_pages_fail_over_to_the_site_bucket_on_5xx" {
  command = plan

  assert {
    condition = [for g in aws_cloudfront_distribution.site.origin_group : {
      codes      = toset(flatten([for f in g.failover_criteria : f.status_codes]))
      members    = [for m in g.member : m.origin_id]
      is_default = g.origin_id == one(aws_cloudfront_distribution.site.default_cache_behavior).target_origin_id
      }] == [{
      codes      = toset([500, 502, 503, 504])
      members    = ["ssr", "site-bucket"]
      is_default = true
    }]
    error_message = "The default behaviour must use one origin group: the renderer first, then the site bucket on 500/502/503/504."
  }

  assert {
    condition = {
      for o in aws_cloudfront_distribution.site.origin : o.origin_id => {
        domain = o.domain_name
        oac    = o.origin_access_control_id
      }
      } == {
      ssr         = { domain = "ssr123.lambda-url.eu-west-2.on.aws", oac = "OAC-SSR" }
      site-bucket = { domain = "akli-site-123456789012.s3.eu-west-2.amazonaws.com", oac = "OAC-BUCKET" }
    }
    error_message = "The renderer origin must be the SSR Function URL signed by the Lambda OAC, and the fallback the new site bucket signed by its own OAC."
  }

  assert {
    condition = (
      aws_lambda_function_url.ssr.authorization_type == "AWS_IAM" &&
      aws_lambda_function_url.ssr.invoke_mode == "RESPONSE_STREAM"
    )
    error_message = "Only CloudFront may call the Function URL, and it must stream."
  }

  assert {
    condition = {
      for p in aws_lambda_permission.ssr_cloudfront : p.action => p.source_arn if p.principal == "cloudfront.amazonaws.com"
      } == {
      "lambda:InvokeFunctionUrl" = "arn:aws:cloudfront::123456789012:distribution/ESITE"
      "lambda:InvokeFunction"    = "arn:aws:cloudfront::123456789012:distribution/ESITE"
    }
    error_message = "The site distribution, and only it, must be allowed to invoke the SSR function through its URL."
  }
}

run "static_assets_and_images_come_straight_from_the_bucket" {
  command = plan

  assert {
    condition = {
      for b in aws_cloudfront_distribution.site.ordered_cache_behavior : b.path_pattern => "${b.target_origin_id}:${b.cache_policy_id}"
      } == merge(
      {
        for ext in ["js", "css", "ico", "svg", "webp", "woff2", "png", "jpg", "json", "xml", "txt", "pdf", "webmanifest"] :
        "*.${ext}" => "site-bucket:658327ea-f89d-4fab-a63d-7e88639e58f6"
      },
      { "images/*" = "site-bucket:CACHE-IMAGES" },
    )
    error_message = "Static files must use CachingOptimized and images/* the image cache policy, both straight from the bucket."
  }
}

run "ssr_function_runs_node_24_on_arm64_with_30_day_logs" {
  command = plan

  assert {
    condition     = aws_lambda_function.ssr.runtime == "nodejs24.x" && aws_lambda_function.ssr.architectures == tolist(["arm64"])
    error_message = "The SSR function must run nodejs24.x on arm64."
  }

  assert {
    condition = (
      aws_cloudwatch_log_group.ssr.name == "/aws/lambda/${aws_lambda_function.ssr.function_name}" &&
      aws_cloudwatch_log_group.ssr.retention_in_days == 30
    )
    error_message = "The SSR function's log group must keep its logs for 30 days."
  }
}

run "site_bucket_is_private_and_tls_only" {
  command = plan

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.site.block_public_acls,
      aws_s3_bucket_public_access_block.site.block_public_policy,
      aws_s3_bucket_public_access_block.site.ignore_public_acls,
      aws_s3_bucket_public_access_block.site.restrict_public_buckets,
    ])
    error_message = "The site bucket must block every kind of public access."
  }

  assert {
    condition = anytrue([
      for s in jsondecode(aws_s3_bucket_policy.site.policy).Statement :
      s.Effect == "Deny" && s.Condition == { Bool = { "aws:SecureTransport" = "false" } }
    ])
    error_message = "The site bucket policy must deny requests that don't use TLS."
  }
}

# --- App Sites (ADR 0003) ---

run "storybook_may_frame_itself_and_the_other_app_sites_may_not" {
  command = plan

  # Storybook's manager UI frames its own iframe.html (#255).
  assert {
    condition = {
      for app, site in module.app_site : app => site.frame_option
      } == {
      pokedex   = "DENY"
      sandbox   = "DENY"
      storybook = "SAMEORIGIN"
      plane     = "DENY"
    }
    error_message = "Storybook must send X-Frame-Options SAMEORIGIN and every other App Site DENY."
  }
}

run "each_app_site_role_invalidates_only_its_own_distribution" {
  command = plan

  assert {
    condition = {
      for app, site in module.app_site : app => toset(flatten([
        for s in jsondecode(site.deploy_role.policy).Statement : s.Resource if s.Action == "cloudfront:CreateInvalidation"
      ]))
      } == {
      for app in ["pokedex", "sandbox", "storybook", "plane"] :
      app => toset(["arn:aws:cloudfront::123456789012:distribution/E${upper(app)}"])
    }
    error_message = "Each App Site's Deploy Role must invalidate its own distribution and nothing else."
  }

}

run "each_certificate_carries_its_services_project_tag" {
  command = plan

  # A certificate belongs to the service whose hostname it covers. #311
  # adopted them all as akli-website.
  assert {
    condition = { for k, cert in aws_acm_certificate.this : k => cert.tags.Project } == {
      site      = "akli-website"
      api       = "akli-api"
      images    = "akli-images"
      pokedex   = "akli-pokedex"
      sandbox   = "akli-sandbox"
      storybook = "akli-storybook"
      plane     = "akli-plane"
    }
    error_message = "Each certificate must carry its service's Project tag: akli-website, akli-api, akli-images or akli-<app>."
  }
}

run "pokedex_api_is_throttled_at_20_per_second_with_burst_40" {
  command = plan

  assert {
    condition     = module.pokedex_api.throttle == { rate_limit = 20, burst_limit = 40 }
    error_message = "The Pokedex API's default stage must be throttled at 20 req/s with burst 40."
  }
}

run "auth_api_is_throttled_at_5_per_second_with_burst_10" {
  command = plan

  # Lower than the other APIs: login is open, so a low ceiling also slows
  # password guessing.
  assert {
    condition     = module.auth_api.throttle == { rate_limit = 5, burst_limit = 10 }
    error_message = "The Auth API's default stage must be throttled at 5 req/s with burst 10."
  }
}

run "only_login_refresh_and_confirm_are_open_on_the_auth_api" {
  command = plan

  assert {
    condition = module.auth_api.route_authorization == {
      "POST /auth/login"                = "NONE"
      "POST /auth/refresh"              = "NONE"
      "POST /auth/confirm-new-password" = "NONE"
      "POST /auth/change-password"      = "JWT"
      "GET /auth/users"                 = "JWT"
      "POST /auth/users"                = "JWT"
      "DELETE /auth/users/{userId}"     = "JWT"
    }
    error_message = "Login, refresh and confirm-new-password must stay open, and every other Auth route must require the JWT."
  }
}

run "auth_jwt_authoriser_trusts_the_adopted_user_pool_and_client" {
  command = plan

  assert {
    condition = module.auth_api.jwt_authorizer == {
      issuer   = "https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_example"
      audience = toset(["exampleclientid"])
    }
    error_message = "The Auth API's JWT authoriser must trust tokens from the adopted user pool, issued to the adopted client."
  }
}

run "auth_functions_keep_logs_90_days_and_pokedex_30" {
  command = plan

  assert {
    condition = {
      auth-handler       = module.auth_handler.log_retention_days
      auth-admin-handler = module.auth_admin_handler.log_retention_days
      pokedex-handler    = module.pokedex_handler.log_retention_days
      } == {
      auth-handler       = 90
      auth-admin-handler = 90
      pokedex-handler    = 30
    }
    error_message = "Auth's two functions must keep logs 90 days and the Pokedex handler 30."
  }
}

# --- Recipes ---

run "recipes_api_is_throttled_at_20_per_second_with_burst_40" {
  command = plan

  assert {
    condition     = module.recipes_api.throttle == { rate_limit = 20, burst_limit = 40 }
    error_message = "The Recipes API's default stage must be throttled at 20 req/s with burst 40."
  }
}

run "only_the_public_recipe_reads_are_open" {
  command = plan

  assert {
    condition = module.recipes_api.route_authorization == {
      "GET /recipes"                    = "NONE"
      "GET /recipes/{slug}"             = "NONE"
      "GET /recipes/tags"               = "NONE"
      "GET /me/recipes"                 = "JWT"
      "GET /recipes/admin"              = "JWT"
      "GET /recipes/admin/{id}"         = "JWT"
      "POST /recipes/drafts"            = "JWT"
      "PATCH /recipes/{id}"             = "JWT"
      "PATCH /recipes/{id}/publish"     = "JWT"
      "PATCH /recipes/{id}/unpublish"   = "JWT"
      "DELETE /recipes/{id}"            = "JWT"
      "POST /recipes/images/upload-url" = "JWT"
    }
    error_message = "Listing, reading by slug and tags must stay open, and every other Recipes route must require the JWT."
  }

  assert {
    condition = module.recipes_api.jwt_authorizer == {
      issuer   = "https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_example"
      audience = toset(["exampleclientid"])
    }
    error_message = "The Recipes API's JWT authoriser must trust tokens from the adopted user pool, issued to the adopted client."
  }
}

run "uploads_trigger_the_resizer" {
  command = plan

  assert {
    condition = [for f in aws_s3_bucket_notification.recipe_images.lambda_function : {
      function = f.lambda_function_arn
      events   = f.events
      prefix   = f.filter_prefix
      }] == [{
      function = "arn:aws:lambda:eu-west-2:123456789012:function:recipes-image-resizer"
      events   = toset(["s3:ObjectCreated:*"])
      prefix   = "uploads/"
    }]
    error_message = "Every new object under uploads/ in the recipe-images bucket, and nothing else, must invoke the resizer."
  }
}

run "removed_recipes_reach_the_image_cleanup" {
  command = plan

  assert {
    condition     = aws_dynamodb_table.recipes.stream_enabled && aws_dynamodb_table.recipes.stream_view_type == "OLD_IMAGE"
    error_message = "The recipes table must stream each removed row's old image."
  }

  assert {
    condition = {
      stream   = aws_lambda_event_source_mapping.recipes_image_cleanup.event_source_arn
      function = aws_lambda_event_source_mapping.recipes_image_cleanup.function_name
      filters  = [for f in one(aws_lambda_event_source_mapping.recipes_image_cleanup.filter_criteria).filter : jsondecode(f.pattern)]
      } == {
      stream   = "arn:aws:dynamodb:eu-west-2:123456789012:table/recipes/stream/2026-12-19T00:00:00.000"
      function = "recipes-image-cleanup"
      filters  = [{ eventName = ["REMOVE"] }]
    }
    error_message = "The recipes stream must send REMOVE events, and only those, to the image cleanup."
  }

  assert {
    condition = {
      retries   = aws_lambda_event_source_mapping.recipes_image_cleanup.maximum_retry_attempts
      bisect    = aws_lambda_event_source_mapping.recipes_image_cleanup.bisect_batch_on_function_error
      onfailure = one(one(aws_lambda_event_source_mapping.recipes_image_cleanup.destination_config).on_failure).destination_arn
      retention = aws_sqs_queue.recipes_image_cleanup_failures.message_retention_seconds
      } == {
      retries   = 3
      bisect    = true
      onfailure = "arn:aws:sqs:eu-west-2:123456789012:recipes-image-cleanup-failures"
      retention = 1209600
    }
    error_message = "A failing cleanup batch must be retried three times, split to isolate the bad record, then kept 14 days on the failure queue."
  }

  assert {
    condition     = module.recipes_image_cleanup.log_retention_days == 30
    error_message = "The image cleanup must keep logs 30 days."
  }
}

run "image_cleanup_reaches_only_the_recipe_images_bucket" {
  command = plan

  assert {
    condition = alltrue([
      for s in jsondecode(module.recipes_image_cleanup.policy).Statement :
      alltrue([for r in flatten([s.Resource]) : startswith(r, "arn:aws:s3:::akli-recipe-images-123456789012-eu-west-2")])
      if anytrue([for a in flatten([s.Action]) : startswith(a, "s3:")])
    ])
    error_message = "The image cleanup's S3 access must reach only the recipe-images bucket."
  }

  assert {
    condition = toset(flatten([
      for s in jsondecode(module.recipes_image_cleanup.policy).Statement : [for a in flatten([s.Action]) : split(":", a)[0]]
    ])) == toset(["s3", "dynamodb", "sqs"])
    error_message = "The image cleanup may touch only S3, the recipes stream and its failure queue."
  }

  assert {
    condition = alltrue([
      for s in jsondecode(module.recipes_image_cleanup.policy).Statement :
      alltrue([for r in flatten([s.Resource]) : startswith(r, "arn:aws:dynamodb:eu-west-2:123456789012:table/recipes/stream/")])
      if anytrue([for a in flatten([s.Action]) : startswith(a, "dynamodb:")])
    ])
    error_message = "The image cleanup may read only the recipes table's stream, never the table."
  }

  assert {
    condition = alltrue([
      for s in jsondecode(module.recipes_image_cleanup.policy).Statement :
      flatten([s.Resource]) == ["arn:aws:sqs:eu-west-2:123456789012:recipes-image-cleanup-failures"]
      if anytrue([for a in flatten([s.Action]) : startswith(a, "sqs:")])
    ])
    error_message = "The image cleanup may send only to its own failure queue."
  }
}

# --- images.akli.dev ---

run "images_serves_recipes_and_blog_and_denies_the_rest" {
  command = plan

  assert {
    condition = {
      for b in aws_cloudfront_distribution.images.ordered_cache_behavior : b.path_pattern => one([
        for o in aws_cloudfront_distribution.images.origin : "${o.domain_name}:${o.origin_access_control_id}" if o.origin_id == b.target_origin_id
      ])
      } == {
      "recipes/*" = "akli-recipe-images-123456789012-eu-west-2.s3.eu-west-2.amazonaws.com:OAC-IMAGES-RECIPES"
      "blog/*"    = "akli-site-123456789012.s3.eu-west-2.amazonaws.com:OAC-IMAGES-SITE"
      "errors/*"  = "akli-recipe-images-123456789012-eu-west-2.s3.eu-west-2.amazonaws.com:OAC-IMAGES-RECIPES"
    }
    error_message = "recipes/* and errors/* must come from the recipe-images bucket and blog/* from the new site bucket, each through an OAC."
  }

  assert {
    condition = [for b in aws_cloudfront_distribution.images.default_cache_behavior : [
      for f in b.function_association : "${f.event_type}:${f.function_arn}"
    ]] == [["viewer-request:arn:aws:cloudfront::123456789012:function/images-default-deny"]]
    error_message = "Every other path must be answered by the default-deny function before any origin is asked."
  }

  assert {
    condition     = strcontains(aws_cloudfront_function.images_default_deny.code, "statusCode: 404")
    error_message = "The default-deny function must answer 404."
  }

  assert {
    condition = toset(concat(
      [for b in aws_cloudfront_distribution.images.default_cache_behavior : b.response_headers_policy_id],
      [for b in aws_cloudfront_distribution.images.ordered_cache_behavior : b.response_headers_policy_id],
    )) == toset(["HEADERS-IMAGES"])
    error_message = "Every images.akli.dev behaviour must carry the security headers."
  }
}

run "images_turns_origin_403s_into_its_404_page" {
  command = plan

  assert {
    condition = [for e in aws_cloudfront_distribution.images.custom_error_response : {
      error = e.error_code, response = tostring(e.response_code), page = e.response_page_path, ttl = e.error_caching_min_ttl
      }] == [{
      error = 403, response = "404", page = "/errors/404.html", ttl = 60
    }]
    error_message = "A 403 from an origin must become a 404 with /errors/404.html, cached for 60 s."
  }

  assert {
    condition = (
      aws_s3_object.images_not_found.bucket == "akli-recipe-images-123456789012-eu-west-2" &&
      aws_s3_object.images_not_found.key == "errors/404.html" &&
      aws_s3_object.images_not_found.content_type == "text/html"
    )
    error_message = "The 404 page must be deployed as HTML to errors/404.html in the recipe-images bucket, which errors/* serves."
  }

  # ListBucket would turn a missing key into a 404 from S3, which skips the
  # error page.
  assert {
    condition = alltrue([
      for policy in [aws_s3_bucket_policy.recipe_images.policy, aws_s3_bucket_policy.site.policy] : alltrue([
        for s in jsondecode(policy).Statement : s.Action == "s3:GetObject"
        if s.Effect == "Allow" && try(s.Condition.StringEquals["AWS:SourceArn"], "") == "arn:aws:cloudfront::123456789012:distribution/EIMAGES"
      ])
    ])
    error_message = "images.akli.dev may only GetObject, so a missing image stays a 403 it can turn into its 404."
  }
}

run "images_reads_only_recipe_images_and_the_site_blog" {
  command = plan

  assert {
    condition = {
      for name, policy in { recipe_images = aws_s3_bucket_policy.recipe_images.policy, site = aws_s3_bucket_policy.site.policy } :
      name => flatten([
        for s in jsondecode(policy).Statement : s.Resource
        if s.Effect == "Allow" && try(s.Condition.StringEquals["AWS:SourceArn"], "") == "arn:aws:cloudfront::123456789012:distribution/EIMAGES"
      ])
      } == {
      recipe_images = ["arn:aws:s3:::akli-recipe-images-123456789012-eu-west-2/*"]
      site          = ["arn:aws:s3:::akli-site-123456789012/blog/*"]
    }
    error_message = "images.akli.dev must read the whole recipe-images bucket and only blog/* from the site bucket."
  }

  assert {
    condition = anytrue([
      for s in jsondecode(aws_s3_bucket_policy.recipe_images.policy).Statement :
      s.Effect == "Deny" && s.Condition == { Bool = { "aws:SecureTransport" = "false" } }
    ])
    error_message = "The recipe-images bucket policy must deny requests that don't use TLS."
  }
}

# --- Paper Plane ---

run "paper_plane_api_is_throttled_at_20_per_second_with_burst_40" {
  command = plan

  assert {
    condition     = module.paper_plane_api.throttle == { rate_limit = 20, burst_limit = 40 }
    error_message = "The Paper Plane API's default stage must be throttled at 20 req/s with burst 40, shared by reads and writes."
  }
}

run "rescore_runs_only_when_the_core_pin_or_rescore_code_changes" {
  command = plan

  # Any other trigger would rescan the whole table for nothing; a missing one
  # would leave the leaderboard on old physics after a release.
  assert {
    condition = aws_lambda_invocation.paper_plane_rescore.triggers == tomap({
      core_version = jsondecode(file("../../package.json")).dependencies["@akli-dev/paper-plane"]
      rescore_zip  = filebase64sha256("../../functions/dist/paper-plane-rescore.zip")
    })
    error_message = "The rescore must run on apply exactly when the @akli-dev/paper-plane pin in package.json or the rescore zip changes."
  }

  assert {
    condition     = aws_lambda_invocation.paper_plane_rescore.function_name == "paper-plane-rescore"
    error_message = "Apply must invoke the rescore function."
  }
}

# --- api.akli.dev ---

run "api_routes_each_path_to_its_api_and_cache_rules_in_order" {
  command = plan

  # CloudFront takes the first pattern that matches, so /recipes/admin* must
  # come before /recipes/* and /paper-plane/entries before /paper-plane/*.
  assert {
    condition = [
      for b in aws_cloudfront_distribution.api.ordered_cache_behavior : {
        path   = b.path_pattern
        origin = one([for o in aws_cloudfront_distribution.api.origin : o.domain_name if o.origin_id == b.target_origin_id])
        cache  = b.cache_policy_id
      }
      ] == [
      { path = "/pokedex/*", origin = "pokedex.execute-api.eu-west-2.amazonaws.com", cache = "CACHE-API-DEFAULT" },
      { path = "/auth/*", origin = "auth.execute-api.eu-west-2.amazonaws.com", cache = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" },
      { path = "/me/*", origin = "recipes.execute-api.eu-west-2.amazonaws.com", cache = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" },
      { path = "/recipes/admin*", origin = "recipes.execute-api.eu-west-2.amazonaws.com", cache = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" },
      { path = "/recipes", origin = "recipes.execute-api.eu-west-2.amazonaws.com", cache = "CACHE-API-RECIPES-READ" },
      { path = "/recipes/*", origin = "recipes.execute-api.eu-west-2.amazonaws.com", cache = "CACHE-API-RECIPES-READ" },
      { path = "/paper-plane/entries", origin = "paperplane.execute-api.eu-west-2.amazonaws.com", cache = "CACHE-API-PAPER-PLANE-ENTRIES" },
      { path = "/paper-plane/*", origin = "paperplane.execute-api.eu-west-2.amazonaws.com", cache = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" },
    ]
    error_message = "api.akli.dev must route each path to its new HTTP API with its cache rule, /recipes/admin* before /recipes/* and /paper-plane/entries before /paper-plane/*; admin, /me, /auth and the rest of /paper-plane uncached."
  }
}

run "api_caches_the_paper_plane_top_list_30_seconds_keyed_on_cursor_and_origin" {
  command = plan

  # Origin is in the key because API Gateway adds CORS headers only for
  # plane.akli.dev; cursor is the only parameter the handler reads.
  assert {
    condition = [for p in aws_cloudfront_cache_policy.api_paper_plane_entries.parameters_in_cache_key_and_forwarded_to_origin : {
      ttl     = [aws_cloudfront_cache_policy.api_paper_plane_entries.min_ttl, aws_cloudfront_cache_policy.api_paper_plane_entries.default_ttl, aws_cloudfront_cache_policy.api_paper_plane_entries.max_ttl]
      headers = flatten([for h in p.headers_config : [for i in h.headers : i.items]])
      queries = flatten([for q in p.query_strings_config : [for i in q.query_strings : i.items]])
      cookies = [for c in p.cookies_config : c.cookie_behavior]
      }] == [{
      ttl     = [0, 30, 30]
      headers = ["Origin"]
      queries = ["cursor"]
      cookies = ["none"]
    }]
    error_message = "The Paper Plane top list must be cached for at most 30 s, keyed on Origin and the cursor parameter only."
  }
}

run "api_caches_public_recipe_reads_60_seconds_keyed_on_origin" {
  command = plan

  # Origin is in the key so a response cached for the SSR fetch, which sends
  # none and gets no CORS headers, never reaches the browser.
  assert {
    condition = [for p in aws_cloudfront_cache_policy.api_recipes_read.parameters_in_cache_key_and_forwarded_to_origin : {
      ttl     = [aws_cloudfront_cache_policy.api_recipes_read.min_ttl, aws_cloudfront_cache_policy.api_recipes_read.default_ttl, aws_cloudfront_cache_policy.api_recipes_read.max_ttl]
      headers = flatten([for h in p.headers_config : [for i in h.headers : i.items]])
      queries = [for q in p.query_strings_config : q.query_string_behavior]
      cookies = [for c in p.cookies_config : c.cookie_behavior]
      }] == [{
      ttl     = [0, 60, 60]
      headers = ["Origin"]
      queries = ["none"]
      cookies = ["none"]
    }]
    error_message = "Public recipe reads must be cached for at most 60 s, keyed on Origin only."
  }
}

run "api_forwards_every_viewer_header_but_host_on_login_and_write_paths" {
  command = plan

  # Without Authorization the authorisers turn every logged-in call away.
  assert {
    condition = toset([
      for b in aws_cloudfront_distribution.api.ordered_cache_behavior : b.path_pattern
      if b.origin_request_policy_id == "b689b0a8-53d0-40ab-baf2-68738e2966ac"
      ]) == toset([
      "/auth/*", "/me/*", "/recipes/admin*", "/recipes", "/recipes/*", "/paper-plane/entries", "/paper-plane/*",
    ])
    error_message = "Every behaviour but /pokedex/* must forward all viewer headers except Host (AllViewerExceptHostHeader)."
  }
}

run "api_sends_the_origin_secret_to_paper_plane_only" {
  command = plan

  assert {
    condition = {
      for o in aws_cloudfront_distribution.api.origin : o.origin_id => { for h in o.custom_header : h.name => h.value }
      } == {
      pokedex       = {}
      auth          = {}
      recipes       = {}
      "paper-plane" = { "X-Origin-Verify" = "origin-secret-value" }
    }
    error_message = "Only the Paper Plane origin may receive X-Origin-Verify, and its value must be the adopted origin secret's."
  }
}

run "api_sends_security_headers_on_every_behaviour" {
  command = plan

  assert {
    condition = toset(concat(
      [for b in aws_cloudfront_distribution.api.default_cache_behavior : b.response_headers_policy_id],
      [for b in aws_cloudfront_distribution.api.ordered_cache_behavior : b.response_headers_policy_id],
    )) == toset(["HEADERS-API"])
    error_message = "Every api.akli.dev behaviour must carry the security headers."
  }
}

run "api_caches_pokedex_reads_5_minutes_keyed_on_every_query_string_and_origin" {
  command = plan

  # Origin is in the key because API Gateway adds CORS headers only for
  # akli.dev and pokedex.akli.dev; without it the browser blocks every read.
  assert {
    condition = [for p in aws_cloudfront_cache_policy.api_pokedex.parameters_in_cache_key_and_forwarded_to_origin : {
      ttl     = [aws_cloudfront_cache_policy.api_pokedex.min_ttl, aws_cloudfront_cache_policy.api_pokedex.default_ttl, aws_cloudfront_cache_policy.api_pokedex.max_ttl]
      headers = flatten([for h in p.headers_config : [for i in h.headers : i.items]])
      queries = [for q in p.query_strings_config : q.query_string_behavior]
      cookies = [for c in p.cookies_config : c.cookie_behavior]
      }] == [{
      ttl     = [0, 300, 300]
      headers = ["Origin"]
      queries = ["all"]
      cookies = ["none"]
    }]
    error_message = "Pokedex reads must be cached for at most 5 minutes, keyed on Origin and every query string only."
  }
}
