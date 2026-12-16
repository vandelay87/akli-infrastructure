mock_provider "aws" {
  mock_resource "aws_cloudfront_distribution" {
    override_during = plan
    defaults        = { arn = "arn:aws:cloudfront::123456789012:distribution/EPOKEDEX" }
  }
}

variables {
  name                     = "pokedex"
  bucket_name              = "akli-pokedex-123456789012"
  domain_name              = "pokedex.akli.dev"
  zone_id                  = "Z0000000000000"
  certificate_arn          = "arn:aws:acm:us-east-1:123456789012:certificate/example"
  deploy_role_name         = "pokedex-deploy"
  deploy_role_description  = "GitHub Actions OIDC deploy role for pokedex"
  github_sub               = "repo:vandelay87/pokedex:ref:refs/heads/main"
  github_oidc_provider_arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
}

run "bucket_blocks_public_access_and_enforces_tls" {
  command = plan

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.this.block_public_acls,
      aws_s3_bucket_public_access_block.this.block_public_policy,
      aws_s3_bucket_public_access_block.this.ignore_public_acls,
      aws_s3_bucket_public_access_block.this.restrict_public_buckets,
    ])
    error_message = "The bucket must block every kind of public access."
  }

  assert {
    condition = anytrue([
      for s in jsondecode(aws_s3_bucket_policy.this.policy).Statement :
      s.Effect == "Deny" && s.Condition == { Bool = { "aws:SecureTransport" = "false" } }
    ])
    error_message = "The bucket policy must deny requests that don't use TLS."
  }
}

run "missing_paths_fall_back_to_the_spa_index" {
  command = plan

  assert {
    condition = toset([
      for r in aws_cloudfront_distribution.this.custom_error_response :
      "${r.error_code}:${r.response_code}:${r.response_page_path}:${r.error_caching_min_ttl}"
    ]) == toset(["403:200:/index.html:300", "404:200:/index.html:300"])
    error_message = "403 and 404 must both serve /index.html with a 200, cached for CloudFront's default 300 s."
  }
}

run "frame_option_defaults_to_deny" {
  command = plan

  assert {
    condition     = aws_cloudfront_response_headers_policy.this.security_headers_config[0].frame_options[0].frame_option == "DENY"
    error_message = "Pages must not be frameable unless the caller says so."
  }
}

run "frame_option_is_configurable" {
  command = plan

  variables {
    frame_option = "SAMEORIGIN"
  }

  assert {
    condition     = aws_cloudfront_response_headers_policy.this.security_headers_config[0].frame_options[0].frame_option == "SAMEORIGIN"
    error_message = "The frame option must follow the caller."
  }
}

run "deploy_role_trusts_only_its_repo_and_reaches_only_its_own_bucket" {
  command = plan

  assert {
    condition = [for s in jsondecode(aws_iam_role.deploy.assume_role_policy).Statement : s.Condition.StringEquals] == [{
      "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
      "token.actions.githubusercontent.com:sub" = "repo:vandelay87/pokedex:ref:refs/heads/main"
    }]
    error_message = "The Deploy Role must trust only the given repo's sub claim."
  }

  assert {
    condition = toset(flatten([
      for s in jsondecode(aws_iam_role_policy.deploy.policy).Statement : s.Resource if startswith(join(",", flatten([s.Action])), "s3:")
    ])) == toset(["arn:aws:s3:::akli-pokedex-123456789012", "arn:aws:s3:::akli-pokedex-123456789012/*"])
    error_message = "The Deploy Role's S3 access must name only its own bucket."
  }
}

run "tags_reach_the_bucket_distribution_and_deploy_role" {
  command = plan

  variables {
    tags = { Project = "akli-pokedex" }
  }

  assert {
    condition = alltrue([
      aws_s3_bucket.this.tags.Project == "akli-pokedex",
      aws_cloudfront_distribution.this.tags.Project == "akli-pokedex",
      aws_iam_role.deploy.tags.Project == "akli-pokedex",
    ])
    error_message = "The caller's Project tag must reach the App Site's resources."
  }
}
