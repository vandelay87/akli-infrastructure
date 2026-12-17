# images.akli.dev: recipe images from the recipe-images bucket under
# `recipes/*` and blog images from the site bucket under `blog/*`. Anything
# else is a 404 from a CloudFront Function, before any origin is asked. A
# missing image is a 403 from S3, which becomes a 404 with the bucket's
# `errors/404.html`. Adopted: the distribution and its A/AAAA records.

locals {
  images_tags = { Project = "akli-images" }

  images_hostname = "images.${local.domain}"

  images_origin_ids = {
    recipe_images = "recipe-images"
    site          = "site-bucket"
  }

  # The error page's TTL, both in CloudFront and on the object.
  images_error_ttl = 60

  # AWS's Managed-CachingDisabled; the same ID in every account.
  caching_disabled_policy_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
}

resource "aws_cloudfront_origin_access_control" "images_recipe_images" {
  name                              = "images-recipe-images-oac"
  description                       = "images.akli.dev to the recipe-images bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_origin_access_control" "images_site" {
  name                              = "images-site-bucket-oac"
  description                       = "images.akli.dev to the akli.dev site bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# The default behaviour's origin is a formality: this answers first.
resource "aws_cloudfront_function" "images_default_deny" {
  name    = "images-default-deny"
  comment = "images.akli.dev: 404 for anything outside recipes/, blog/ and errors/"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = <<-EOT
    function handler(event) {
      return { statusCode: 404, statusDescription: 'Not Found' };
    }
  EOT
}

resource "aws_cloudfront_cache_policy" "images_distribution" {
  name        = "images-cache"
  default_ttl = 2592000  # 30 days
  max_ttl     = 31536000 # 365 days
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["Accept", "CloudFront-Viewer-Country"]
      }
    }
    query_strings_config {
      query_string_behavior = "all"
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "images" {
  name = "images-security-headers"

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

resource "aws_cloudfront_distribution" "images" {
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2"
  price_class     = "PriceClass_All"
  aliases         = [local.images_hostname]

  origin {
    origin_id                = local.images_origin_ids.recipe_images
    domain_name              = aws_s3_bucket.recipe_images.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.images_recipe_images.id
  }

  origin {
    origin_id                = local.images_origin_ids.site
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.images_site.id
  }

  default_cache_behavior {
    target_origin_id           = local.images_origin_ids.recipe_images
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_disabled_policy_id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.images.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.images_default_deny.arn
    }
  }

  # A list, not a map, to keep the adopted order; the patterns don't overlap.
  dynamic "ordered_cache_behavior" {
    for_each = [
      { path = "recipes/*", origin = local.images_origin_ids.recipe_images },
      { path = "blog/*", origin = local.images_origin_ids.site },
      { path = "errors/*", origin = local.images_origin_ids.recipe_images },
    ]

    content {
      path_pattern               = ordered_cache_behavior.value.path
      target_origin_id           = ordered_cache_behavior.value.origin
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = aws_cloudfront_cache_policy.images_distribution.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.images.id
    }
  }

  # The buckets don't grant ListBucket, so a missing key is a 403.
  custom_error_response {
    error_code            = 403
    response_code         = 404
    response_page_path    = "/${aws_s3_object.images_not_found.key}"
    error_caching_min_ttl = local.images_error_ttl
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate.this["images"].arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  tags = local.images_tags

  lifecycle {
    prevent_destroy = true
  }
}

# Served through the `errors/*` behaviour from the recipe-images bucket.
resource "aws_s3_object" "images_not_found" {
  bucket        = aws_s3_bucket.recipe_images.id
  key           = "errors/404.html"
  source        = "${path.module}/../../assets/errors/404.html"
  etag          = filemd5("${path.module}/../../assets/errors/404.html")
  content_type  = "text/html"
  cache_control = "max-age=${local.images_error_ttl}"

  tags = local.images_tags
}

resource "aws_route53_record" "images" {
  for_each = toset(["A", "AAAA"])

  zone_id = aws_route53_zone.akli_dev.zone_id
  name    = local.images_hostname
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.images.domain_name
    zone_id                = aws_cloudfront_distribution.images.hosted_zone_id
    evaluate_target_health = false
  }
}
