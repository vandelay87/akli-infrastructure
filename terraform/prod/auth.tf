# Auth API: the adopted Cognito user pool, its client and groups, two handlers
# behind a throttled HTTP API with a JWT authoriser, and three alarms.
# api.akli.dev routes /auth/* here. Users sign in with their email; nobody
# signs up, an admin invites them.

locals {
  auth_tags   = { Project = "auth" }
  auth_groups = toset(["admin", "contributor"])
}

# --- Adopted: users, passwords, the client ID in frontends, group membership ---

resource "aws_cognito_user_pool" "auth" {
  name                     = "akli-auth-user-pool"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "OFF"
  user_pool_tier           = "ESSENTIALS"

  password_policy {
    minimum_length                   = 8
    require_uppercase                = true
    require_lowercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 7
  }

  admin_create_user_config {
    allow_admin_create_user_only = true

    invite_message_template {
      email_subject = "Your akli.dev account invitation"
      email_message = "Hello {username}, you have been invited to join akli.dev. Your temporary password is {####}."
    }
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_phone_number"
      priority = 1
    }

    recovery_mechanism {
      name     = "verified_email"
      priority = 2
    }
  }

  email_configuration {
    email_sending_account = "COGNITO_DEFAULT"
  }

  tags = local.auth_tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_cognito_user_pool_client" "auth" {
  name         = "akli-auth-client"
  user_pool_id = aws_cognito_user_pool.auth.id

  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  access_token_validity  = 1
  refresh_token_validity = 30
  # Never set before Terraform, so Cognito's default of 1 hour applied. The provider
  # always sends an ID token unit, so the hour is stated outright.
  id_token_validity = 1

  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_cognito_user_group" "auth" {
  for_each = local.auth_groups

  name         = each.key
  user_pool_id = aws_cognito_user_pool.auth.id

  lifecycle {
    prevent_destroy = true
  }
}

# --- Handlers ---

module "auth_handler" {
  source = "../modules/lambda-function"

  name               = "auth-handler"
  description        = "Auth API: login, refresh, confirm a new password and change password"
  filename           = "${path.module}/../../functions/dist/auth-handler.zip"
  log_retention_days = 90

  environment = {
    USER_POOL_ID        = aws_cognito_user_pool.auth.id
    USER_POOL_CLIENT_ID = aws_cognito_user_pool_client.auth.id
  }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["cognito-idp:InitiateAuth", "cognito-idp:RespondToAuthChallenge"]
      Resource = aws_cognito_user_pool.auth.arn
    }]
  })

  tags = local.auth_tags
}

module "auth_admin_handler" {
  source = "../modules/lambda-function"

  name               = "auth-admin-handler"
  description        = "Auth API: list, invite and delete users"
  filename           = "${path.module}/../../functions/dist/auth-admin-handler.zip"
  log_retention_days = 90

  environment = {
    USER_POOL_ID = aws_cognito_user_pool.auth.id
  }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "cognito-idp:AdminCreateUser",
        "cognito-idp:AdminDeleteUser",
        "cognito-idp:AdminAddUserToGroup",
        "cognito-idp:ListUsers",
        "cognito-idp:ListUsersInGroup",
      ]
      Resource = aws_cognito_user_pool.auth.arn
    }]
  })

  tags = local.auth_tags
}

# --- API ---

module "auth_api" {
  source = "../modules/http-api"

  name = "auth-api"
  # Stricter than the other APIs: login, refresh and confirm-new-password are
  # open routes, so a lower ceiling also slows password guessing.
  throttle_rate_limit  = 5
  throttle_burst_limit = 10

  cors = {
    allow_origins = ["https://akli.dev"]
    allow_methods = ["GET", "POST", "DELETE"]
    allow_headers = ["Content-Type", "Authorization"]
  }

  functions = {
    handler = {
      function_name = module.auth_handler.function_name
      invoke_arn    = module.auth_handler.invoke_arn
    }
    admin = {
      function_name = module.auth_admin_handler.function_name
      invoke_arn    = module.auth_admin_handler.invoke_arn
    }
  }

  routes = {
    "POST /auth/login"                = { function = "handler" }
    "POST /auth/refresh"              = { function = "handler" }
    "POST /auth/confirm-new-password" = { function = "handler" }
    "POST /auth/change-password"      = { function = "handler", authorizer = "jwt" }
    "GET /auth/users"                 = { function = "admin", authorizer = "jwt" }
    "POST /auth/users"                = { function = "admin", authorizer = "jwt" }
    "DELETE /auth/users/{userId}"     = { function = "admin", authorizer = "jwt" }
  }

  jwt_authorizer = {
    issuer   = "https://${aws_cognito_user_pool.auth.endpoint}"
    audience = [aws_cognito_user_pool_client.auth.id]
  }

  tags = local.auth_tags
}

# --- Alarms ---
# No actions: they show in the CloudWatch console, as they did before Terraform.

resource "aws_cloudwatch_metric_alarm" "auth_failed_logins" {
  alarm_name          = "auth-failed-logins"
  namespace           = "AuthApi"
  metric_name         = "FailedLogins"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10
  comparison_operator = "GreaterThanOrEqualToThreshold"

  tags = local.auth_tags
}

resource "aws_cloudwatch_metric_alarm" "auth_function_errors" {
  for_each = {
    auth-handler-errors       = module.auth_handler.function_name
    auth-admin-handler-errors = module.auth_admin_handler.function_name
  }

  alarm_name          = each.key
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = each.value }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"

  tags = local.auth_tags
}
