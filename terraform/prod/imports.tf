# Import and moved blocks for adopted resources. They only act on the first apply that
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
  to = aws_iam_role.personal_website_deploy
  id = "personal-website-deploy"
}

# #311 adopted all five Deploy Roles in github_oidc.tf, keyed by app. Four now
# live in the app-site module and personal-website's has its own address.
# The App Sites' CDK-named inline policies give way to the module's `deploy`
# policy, and CloudFormation deletes the old ones with their stacks.
moved {
  from = aws_iam_role.deploy["personal-website"]
  to   = aws_iam_role.personal_website_deploy
}

moved {
  from = aws_iam_role_policy.deploy["deploy"]
  to   = aws_iam_role_policy.personal_website_deploy
}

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

# --- App Sites ---

locals {
  # Distribution IDs are GitHub variables in the app repos, not secrets.
  app_site_distribution_ids = {
    pokedex   = "E1H0FBJL4UTT9M"
    sandbox   = "E1TVGFHZ9YFTYS"
    storybook = "E1EIIN5OIXE9X"
    plane     = "E3QP66F5GW791M"
  }
}

import {
  for_each = local.app_site_distribution_ids
  to       = module.app_site[each.key].aws_cloudfront_distribution.this
  id       = each.value
}

import {
  for_each = local.app_site_distribution_ids
  to       = module.app_site[each.key].aws_iam_role.deploy
  id       = local.app_sites[each.key].deploy_role_name
}

import {
  for_each = {
    for pair in setproduct(keys(local.app_site_distribution_ids), ["A", "AAAA"]) : "${pair[0]}_${pair[1]}" => {
      app  = pair[0]
      type = pair[1]
    }
  }
  to = module.app_site[each.value.app].aws_route53_record.this[each.value.type]
  id = "${data.aws_route53_zone.akli_dev.zone_id}_${each.value.app}.${local.domain}_${each.value.type}"
}

# --- Pokedex ---

import {
  to = aws_dynamodb_table.pokedex_pokemon
  id = "pokedex-pokemon"
}

# --- Auth ---

data "aws_cognito_user_pools" "auth" {
  name = "akli-auth-user-pool"
}

data "aws_cognito_user_pool_clients" "auth" {
  user_pool_id = one(data.aws_cognito_user_pools.auth.ids)
}

locals {
  auth_user_pool_id = one(data.aws_cognito_user_pools.auth.ids)
  auth_client_id = one([
    for i, name in data.aws_cognito_user_pool_clients.auth.client_names :
    data.aws_cognito_user_pool_clients.auth.client_ids[i] if name == "akli-auth-client"
  ])
}

import {
  to = aws_cognito_user_pool.auth
  id = local.auth_user_pool_id
}

import {
  to = aws_cognito_user_pool_client.auth
  id = "${local.auth_user_pool_id}/${local.auth_client_id}"
}

import {
  for_each = local.auth_groups
  to       = aws_cognito_user_group.auth[each.key]
  id       = "${local.auth_user_pool_id}/${each.key}"
}

# --- Recipes ---

import {
  to = aws_dynamodb_table.recipes
  id = "recipes"
}

# The bucket and each part of its configuration, all set by CDK, so the plan
# shows what changes in place rather than overwriting it unseen.
import {
  to = aws_s3_bucket.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_public_access_block.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_ownership_controls.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_server_side_encryption_configuration.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_lifecycle_configuration.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_cors_configuration.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_policy.recipe_images
  id = local.recipe_images_bucket_name
}

import {
  to = aws_s3_bucket_notification.recipe_images
  id = local.recipe_images_bucket_name
}

# --- images.akli.dev ---

import {
  to = aws_cloudfront_distribution.images
  id = "ELC1X6H7LSJXQ"
}

import {
  for_each = toset(["A", "AAAA"])
  to       = aws_route53_record.images[each.key]
  id       = "${data.aws_route53_zone.akli_dev.zone_id}_${local.images_hostname}_${each.key}"
}

# --- Paper Plane ---

import {
  to = aws_dynamodb_table.paper_plane_entries
  id = "paper-plane-entries"
}

import {
  to = aws_dynamodb_table.paper_plane_rate_limits
  id = "paper-plane-rate-limits"
}

# Imported by ARN, whose suffix Secrets Manager generated.
data "aws_secretsmanager_secret" "paper_plane_origin" {
  name = "paper-plane/origin-verify"
}

import {
  to = aws_secretsmanager_secret.paper_plane_origin
  id = data.aws_secretsmanager_secret.paper_plane_origin.arn
}

# --- api.akli.dev ---

import {
  to = aws_cloudfront_distribution.api
  id = "E3PUJ2Z5J4DTD1"
}

# CDK made the A record only.
import {
  to = aws_route53_record.api
  id = "${data.aws_route53_zone.akli_dev.zone_id}_${local.api_hostname}_A"
}
