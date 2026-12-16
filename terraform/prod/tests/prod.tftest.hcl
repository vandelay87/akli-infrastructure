mock_provider "aws" {
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "123456789012" }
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
  target          = aws_iam_role_policy.deploy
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

run "deploy_roles_trust_only_their_repos_main_branch" {
  command = plan

  # Carried over character for character from the CDK roles. akli-ui and
  # paper-plane use GitHub's ID-embedded sub format (#253, #284).
  assert {
    condition = {
      for app, trust in merge(
        { for app, role in aws_iam_role.deploy : app => role.assume_role_policy },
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
      [for role in aws_iam_role.deploy : role.name],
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
        for app, role in aws_iam_role.deploy : app => toset(flatten([
          for p in aws_iam_role_policy.deploy : [
            for s in jsondecode(p.policy).Statement : s.Resource if anytrue([for a in flatten([s.Action]) : startswith(a, "s3:")])
          ] if p.role == role.name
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
    condition = toset(flatten([
      for p in aws_iam_role_policy.deploy : [
        for s in jsondecode(p.policy).Statement : p.role if anytrue([for a in flatten([s.Action]) : startswith(a, "lambda:")])
      ]
    ])) == toset(["personal-website-deploy"])
    error_message = "Only personal-website's Deploy Role may touch the SSR function."
  }
}

run "personal_website_reaches_only_the_site_distribution_and_ssr_function" {
  command = plan

  assert {
    condition = toset(flatten([
      for p in aws_iam_role_policy.deploy : [
        for s in jsondecode(p.policy).Statement : s.Resource if s.Action == "cloudfront:CreateInvalidation"
      ] if p.role == "personal-website-deploy"
    ])) == toset(["arn:aws:cloudfront::123456789012:distribution/ESITE"])
    error_message = "personal-website's Deploy Role must invalidate the site distribution and nothing else."
  }

  assert {
    condition = toset(flatten([
      for p in aws_iam_role_policy.deploy : [
        for s in jsondecode(p.policy).Statement : s.Resource if anytrue([for a in flatten([s.Action]) : startswith(a, "lambda:")])
      ]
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

  assert {
    condition = alltrue([
      for site in module.app_site : !strcontains(site.deploy_role.policy, "lambda:")
    ])
    error_message = "No App Site's Deploy Role may touch the SSR function."
  }
}

run "app_site_certificates_carry_their_apps_project_tag" {
  command = plan

  # #311 adopted them as akli-website; every App Site resource is tagged for its app.
  assert {
    condition = {
      for app in ["pokedex", "sandbox", "storybook", "plane"] : app => aws_acm_certificate.this[app].tags.Project
      } == {
      pokedex   = "akli-pokedex"
      sandbox   = "akli-sandbox"
      storybook = "akli-storybook"
      plane     = "akli-plane"
    }
    error_message = "Each App Site's certificate must carry Project = akli-<app>."
  }
}
