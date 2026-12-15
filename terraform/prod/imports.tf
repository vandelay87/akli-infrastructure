# Import blocks for adopted resources. They only act on the first apply that
# finds a resource missing from state; ticket 14 (#320) removes this file after
# the cutover. IDs are looked up by name, so no account-specific ID lands in
# the repo.

# --- DNS and certificates ---

data "aws_route53_zone" "akli_dev" {
  name         = local.domain
  private_zone = false
}

import {
  to = aws_route53_zone.akli_dev
  id = data.aws_route53_zone.akli_dev.zone_id
}

data "aws_acm_certificate" "adopted" {
  for_each = local.certificates
  provider = aws.us_east_1

  domain      = each.value.domain_name
  statuses    = ["ISSUED"]
  most_recent = true
}

import {
  for_each = local.certificates
  to       = aws_acm_certificate.this[each.key]
  id       = data.aws_acm_certificate.adopted[each.key].arn
}

import {
  for_each = local.certificate_domains
  to       = aws_route53_record.certificate_validation[each.key]
  id = join("_", [
    data.aws_route53_zone.akli_dev.zone_id,
    trimsuffix(local.certificate_validation_options[each.key].resource_record_name, "."),
    local.certificate_validation_options[each.key].resource_record_type,
  ])
}

# --- GitHub OIDC provider and Deploy Roles ---

import {
  to = aws_iam_openid_connect_provider.github
  id = "arn:aws:iam::${local.account_id}:oidc-provider/token.actions.githubusercontent.com"
}

import {
  for_each = local.deploy_roles
  to       = aws_iam_role.deploy[each.key]
  id       = each.value.name
}

# Rescoped roles' `deploy` policies are new; only the CDK-named ones exist.
import {
  for_each = { for name, p in local.deploy_role_policies : name => p if name != "deploy" }
  to       = aws_iam_role_policy.deploy[each.key]
  id       = "${local.deploy_roles[each.value.app].name}:${each.key}"
}

# --- Site ---

import {
  to = aws_cloudfront_distribution.site
  id = "E26U1RZQEHCH13"
}

import {
  to = aws_lambda_function.ssr
  id = local.ssr_function_name
}

import {
  to = aws_lambda_function_url.ssr
  id = local.ssr_function_name
}

# Lambda created it on first invoke, with no retention.
import {
  to = aws_cloudwatch_log_group.ssr
  id = "/aws/lambda/${local.ssr_function_name}"
}

import {
  for_each = toset([for h in local.site_hostnames : "${h}_A"])
  to       = aws_route53_record.site[each.key]
  id       = "${data.aws_route53_zone.akli_dev.zone_id}_${each.key}"
}
