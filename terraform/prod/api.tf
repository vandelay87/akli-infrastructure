# api.akli.dev: one distribution in front of the Pokedex, Auth, Recipes and
# Paper Plane HTTP APIs, one origin each. Two kinds of read are cached
# briefly: the Paper Plane top list for 30 s and the public recipe reads for
# 60 s. Everything that needs a login or writes goes straight to its API.
# Adopted: the distribution and its A record.

locals {
  api_tags = { Project = "akli-api" }

  api_hostname = "api.${local.domain}"

  # Each API's endpoint, keyed by its origin ID.
  api_origins = {
    pokedex     = module.pokedex_api.api_endpoint
    auth        = module.auth_api.api_endpoint
    recipes     = module.recipes_api.api_endpoint
    paper-plane = module.paper_plane_api.api_endpoint
  }

  # AWS's Managed-AllViewerExceptHostHeader: every viewer header (Authorization
  # included) and the CloudFront-* headers, but not Host, which API Gateway
  # needs to be its own. The same ID in every account.
  all_viewer_except_host_header_policy_id = "b689b0a8-53d0-40ab-baf2-68738e2966ac"

  api_all_methods = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]

  # In CloudFront's order: the first pattern that matches wins.
  api_behaviours = [
    {
      path                     = "/pokedex/*"
      origin                   = "pokedex"
      cache_policy_id          = aws_cloudfront_cache_policy.api_pokedex.id
      origin_request_policy_id = aws_cloudfront_origin_request_policy.api_query_strings.id
      allowed_methods          = ["GET", "HEAD"]
    },
    {
      path                     = "/auth/*"
      origin                   = "auth"
      cache_policy_id          = local.caching_disabled_policy_id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = local.api_all_methods
    },
    {
      path                     = "/me/*"
      origin                   = "recipes"
      cache_policy_id          = local.caching_disabled_policy_id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = local.api_all_methods
    },
    # GET /recipes/admin and /recipes/admin/{id} need a login, so they are
    # never cached. Before /recipes/*, which would otherwise match them first
    # and serve one admin's response to anyone.
    {
      path                     = "/recipes/admin*"
      origin                   = "recipes"
      cache_policy_id          = local.caching_disabled_policy_id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = local.api_all_methods
    },
    # Public reads (list, tags, one recipe by slug) come from the edge cache.
    # Writes share these paths: CloudFront never caches them, and the origin
    # request policy still forwards their Authorization header.
    {
      path                     = "/recipes"
      origin                   = "recipes"
      cache_policy_id          = aws_cloudfront_cache_policy.api_recipes_read.id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = local.api_all_methods
    },
    {
      path                     = "/recipes/*"
      origin                   = "recipes"
      cache_policy_id          = aws_cloudfront_cache_policy.api_recipes_read.id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = local.api_all_methods
    },
    # The top list only (not /paper-plane/entries/*). Before /paper-plane/*,
    # which would otherwise match it first.
    {
      path                     = "/paper-plane/entries"
      origin                   = "paper-plane"
      cache_policy_id          = aws_cloudfront_cache_policy.api_paper_plane_entries.id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    },
    # Submissions and renames write, and a player's entry changes with every
    # new best, so nothing else is cached.
    {
      path                     = "/paper-plane/*"
      origin                   = "paper-plane"
      cache_policy_id          = local.caching_disabled_policy_id
      origin_request_policy_id = local.all_viewer_except_host_header_policy_id
      allowed_methods          = local.api_all_methods
    },
  ]
}

# Proves to the Paper Plane handler that a request came through api.akli.dev
# (see functions/paper-plane/paper-plane-origin.ts). The value lands in state,
# which the spec accepts: the state bucket is private, encrypted and TLS-only.
# Looked up by name rather than through the resource, so the read doesn't wait
# on it: a planned change to the secret (a create, under the test mocks) would
# defer the value to apply.
data "aws_secretsmanager_secret_version" "paper_plane_origin" {
  secret_id = local.paper_plane_origin_secret_name
}

# --- Policies ---

# Pokedex reads: 5 minutes, keyed on Origin and every query string. Origin is
# there because API Gateway only adds CORS headers when Origin matches akli.dev
# or pokedex.akli.dev, so a response cached for a request without it must not
# reach the Pokedex app in the browser.
resource "aws_cloudfront_cache_policy" "api_pokedex" {
  name        = "api-default-cache"
  default_ttl = 300
  max_ttl     = 300
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["Origin"]
      }
    }
    query_strings_config {
      query_string_behavior = "all"
    }
  }
}

# Paper Plane top list: a short TTL caps what repeated reads cost, at the
# price of a new best taking up to 30 s to show. Only `cursor` keys a page
# (the handler reads nothing else), so made-up parameters can't skip the
# cache. Origin is in the key because API Gateway only adds CORS headers when
# Origin matches plane.akli.dev, so a response cached for a request without it
# must not reach the game.
resource "aws_cloudfront_cache_policy" "api_paper_plane_entries" {
  name        = "api-paper-plane-entries-cache"
  default_ttl = 30
  max_ttl     = 30
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["Origin"]
      }
    }
    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings {
        items = ["cursor"]
      }
    }
  }
}

# Public recipe reads: a short TTL caps what repeated reads cost, at the price
# of a publish or unpublish taking up to 60 s to show. No public read uses a
# query string, so none is in the key and made-up parameters can't skip the
# cache (origin requests still carry them). Origin is in the key because API
# Gateway only adds CORS headers when Origin matches akli.dev, so a response
# cached for the SSR fetch, which sends none, must not reach the browser.
# Authorization stays out of the key: public reads ignore it.
resource "aws_cloudfront_cache_policy" "api_recipes_read" {
  name        = "api-recipes-read-cache"
  default_ttl = 60
  max_ttl     = 60
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["Origin"]
      }
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

# Pokedex: query strings only. Origin still arrives, through the cache key.
# Host stays API Gateway's own.
resource "aws_cloudfront_origin_request_policy" "api_query_strings" {
  name = "api-query-strings"

  cookies_config {
    cookie_behavior = "none"
  }
  headers_config {
    header_behavior = "none"
  }
  query_strings_config {
    query_string_behavior = "all"
  }
}

resource "aws_cloudfront_response_headers_policy" "api" {
  name = "api-security-headers"

  security_headers_config {
    content_type_options {
      override = true
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }

    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = true
      override                   = true
    }
  }
}

# --- Distribution ---

resource "aws_cloudfront_distribution" "api" {
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2"
  price_class     = "PriceClass_100"
  aliases         = [local.api_hostname]

  dynamic "origin" {
    for_each = local.api_origins

    content {
      origin_id = origin.key
      # `api_endpoint` is https://<id>.execute-api...; CloudFront wants the bare host.
      domain_name = trimprefix(origin.value, "https://")

      custom_origin_config {
        http_port              = 80
        https_port             = 443
        origin_protocol_policy = "https-only"
        origin_ssl_protocols   = ["TLSv1.2"]
      }

      dynamic "custom_header" {
        for_each = origin.key == "paper-plane" ? [data.aws_secretsmanager_secret_version.paper_plane_origin.secret_string] : []

        content {
          name  = "X-Origin-Verify"
          value = custom_header.value
        }
      }
    }
  }

  # No API answers at the root; the Pokedex API returns its 404.
  default_cache_behavior {
    target_origin_id           = "pokedex"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_disabled_policy_id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.api.id
  }

  dynamic "ordered_cache_behavior" {
    for_each = local.api_behaviours

    content {
      path_pattern               = ordered_cache_behavior.value.path
      target_origin_id           = ordered_cache_behavior.value.origin
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ordered_cache_behavior.value.allowed_methods
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = ordered_cache_behavior.value.cache_policy_id
      origin_request_policy_id   = ordered_cache_behavior.value.origin_request_policy_id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.api.id
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate.this["api"].arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  tags = local.api_tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route53_record" "api" {
  zone_id = aws_route53_zone.akli_dev.zone_id
  name    = local.api_hostname
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.api.domain_name
    zone_id                = aws_cloudfront_distribution.api.hosted_zone_id
    evaluate_target_health = false
  }
}
