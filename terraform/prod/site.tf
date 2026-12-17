# akli.dev and www: server-rendered by the SSR function, with the site bucket
# as failover (ADR 0002). Adopted: the distribution (its ID is a GitHub
# variable in personal-website), the SSR function (its name is one too), its
# Function URL and log group, and the A records. Everything else is new.
locals {
  site_tags = { Project = "akli-website" }

  site_hostnames = [local.domain, "www.${local.domain}"]

  site_bucket_name = "akli-site-${local.account_id}"
  site_bucket_arn  = "arn:aws:s3:::${local.site_bucket_name}"

  # CDK's generated name, kept: personal-website deploys code to it by name.
  ssr_function_name = "AkliInfrastructureStack-SsrFunctionD22C6F1E-4L5yOI8lhjIC"

  site_origin_ids = {
    ssr    = "ssr"
    bucket = "site-bucket"
    group  = "ssr-with-bucket-failover"
  }

  # AWS's Managed-CachingOptimized. Managed policy IDs are the same in every
  # account: https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html
  caching_optimized_policy_id = "658327ea-f89d-4fab-a63d-7e88639e58f6"

  # Served straight from the bucket, never rendered.
  site_static_extensions = ["js", "css", "ico", "svg", "webp", "woff2", "png", "jpg", "json", "xml", "txt", "pdf", "webmanifest"]
}

# --- Bucket: the static build, and the failover when the renderer 5xxs ---

resource "aws_s3_bucket" "site" {
  bucket = local.site_bucket_name

  tags = local.site_tags
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket = aws_s3_bucket.site.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [local.site_bucket_arn, "${local.site_bucket_arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        # ListBucket keeps a missing key a 404 rather than a 403, as today.
        Sid       = "AllowSiteDistributionRead"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = ["s3:GetObject", "s3:ListBucket"]
        Resource  = [local.site_bucket_arn, "${local.site_bucket_arn}/*"]
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
      },
      {
        # images.akli.dev serves `blog/*` from here (images.tf). No
        # ListBucket, so a missing image is a 403 that it turns into its 404.
        Sid       = "AllowImagesDistributionReadBlog"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${local.site_bucket_arn}/blog/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.images.arn } }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.site]
}

# --- SSR function: Terraform owns its configuration, personal-website its code ---

resource "aws_cloudwatch_log_group" "ssr" {
  name              = "/aws/lambda/${local.ssr_function_name}"
  retention_in_days = 30

  tags = local.site_tags
}

resource "aws_iam_role" "ssr" {
  name = "site-ssr"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })

  tags = local.site_tags
}

resource "aws_iam_role_policy" "ssr_logs" {
  name = "logs"
  role = aws_iam_role.ssr.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.ssr.arn}:*"
    }]
  })
}

# Only read if the function is ever created from scratch: a stub that 503s,
# so CloudFront serves the static build until personal-website ships the
# renderer.
data "archive_file" "ssr_stub" {
  type        = "zip"
  output_path = "${path.module}/.terraform/ssr-stub.zip"

  source {
    filename = "index.mjs"
    content  = "export const handler = async () => ({ statusCode: 503 })\n"
  }
}

# Lambda changes architecture only through UpdateFunctionCode, and Terraform
# ignores the code. So the cutover re-uploads the live code with
# `--architectures arm64` before the first apply (spec, Cutover phase 2), and
# this root must not be applied while the function is still on x86_64.
resource "aws_lambda_function" "ssr" {
  function_name = local.ssr_function_name
  description   = "SSR renderer for akli.dev; personal-website ships the code"
  role          = aws_iam_role.ssr.arn
  filename      = data.archive_file.ssr_stub.output_path
  handler       = "index.handler"
  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  memory_size   = 256
  timeout       = 10

  depends_on = [aws_cloudwatch_log_group.ssr, aws_iam_role_policy.ssr_logs]

  tags = local.site_tags

  lifecycle {
    prevent_destroy = true
    # personal-website ships the code with `aws lambda update-function-code`.
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_function_url" "ssr" {
  function_name      = aws_lambda_function.ssr.function_name
  authorization_type = "AWS_IAM"
  invoke_mode        = "RESPONSE_STREAM"
}

# CloudFront's Lambda OAC needs both actions.
resource "aws_lambda_permission" "ssr_cloudfront" {
  for_each = toset(["lambda:InvokeFunctionUrl", "lambda:InvokeFunction"])

  statement_id  = "site-distribution-${replace(each.key, "lambda:", "")}"
  function_name = aws_lambda_function.ssr.function_name
  action        = each.key
  principal     = "cloudfront.amazonaws.com"
  source_arn    = aws_cloudfront_distribution.site.arn
}

# --- Distribution ---

resource "aws_cloudfront_origin_access_control" "site_bucket" {
  name                              = "site-bucket-oac"
  description                       = "CloudFront to the akli.dev site bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_origin_access_control" "ssr" {
  name                              = "site-ssr-oac"
  description                       = "CloudFront to the SSR Function URL"
  origin_access_control_origin_type = "lambda"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Rendered pages. Compression is left off the cache key, as CDK had it.
resource "aws_cloudfront_cache_policy" "ssr" {
  name        = "site-ssr-cache"
  default_ttl = 60
  max_ttl     = 60
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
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
}

resource "aws_cloudfront_cache_policy" "images" {
  name        = "site-images-cache"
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

resource "aws_cloudfront_response_headers_policy" "site" {
  name = "site-security-headers"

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

resource "aws_cloudfront_distribution" "site" {
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2"
  price_class         = "PriceClass_100"
  aliases             = local.site_hostnames
  default_root_object = "index.html"

  origin {
    origin_id                = local.site_origin_ids.ssr
    domain_name              = trimsuffix(trimprefix(aws_lambda_function_url.ssr.function_url, "https://"), "/")
    origin_access_control_id = aws_cloudfront_origin_access_control.ssr.id

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  origin {
    origin_id                = local.site_origin_ids.bucket
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site_bucket.id
  }

  # A broken renderer degrades the site to the static build instead of
  # taking it down.
  origin_group {
    origin_id = local.site_origin_ids.group

    failover_criteria {
      status_codes = [500, 502, 503, 504]
    }

    member {
      origin_id = local.site_origin_ids.ssr
    }

    member {
      origin_id = local.site_origin_ids.bucket
    }
  }

  default_cache_behavior {
    target_origin_id           = local.site_origin_ids.group
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.ssr.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
  }

  dynamic "ordered_cache_behavior" {
    for_each = local.site_static_extensions

    content {
      path_pattern               = "*.${ordered_cache_behavior.value}"
      target_origin_id           = local.site_origin_ids.bucket
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = local.caching_optimized_policy_id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
    }
  }

  ordered_cache_behavior {
    path_pattern               = "images/*"
    target_origin_id           = local.site_origin_ids.bucket
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.images.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate.this["site"].arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  tags = local.site_tags

  lifecycle {
    prevent_destroy = true
  }
}

# A records are adopted; the AAAA records are new.
resource "aws_route53_record" "site" {
  for_each = {
    for pair in setproduct(local.site_hostnames, ["A", "AAAA"]) : "${pair[0]}_${pair[1]}" => {
      name = pair[0]
      type = pair[1]
    }
  }

  zone_id = aws_route53_zone.akli_dev.zone_id
  name    = each.value.name
  type    = each.value.type

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}
