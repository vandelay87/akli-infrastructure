# Paper Plane leaderboard (plane.akli.dev): the adopted entries and
# rate-limit tables and origin secret, a handler that scores every submission
# by re-running the flight simulation from `@akli-dev/paper-plane`, a rescore
# function run on apply whenever the pin changes, and a throttled HTTP API.
# api.akli.dev routes /paper-plane/* here.

locals {
  paper_plane_tags = { Project = "paper-plane" }

  paper_plane_origin_secret_name = "paper-plane/origin-verify"
}

# --- Adopted: the leaderboard ---

# One entry per player.
resource "aws_dynamodb_table" "paper_plane_entries" {
  name         = "paper-plane-entries"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "playerId"

  attribute {
    name = "playerId"
    type = "S"
  }

  attribute {
    name = "board"
    type = "S"
  }

  attribute {
    name = "distance"
    type = "N"
  }

  attribute {
    name = "entryId"
    type = "S"
  }

  # Every entry shares one `board` value, so this index holds the whole board
  # sorted by distance: top-N, paging and rank counts. It carries only public
  # fields, never the stored design or throw.
  global_secondary_index {
    name               = "by-distance"
    projection_type    = "INCLUDE"
    non_key_attributes = ["displayName", "silhouette"]

    key_schema {
      attribute_name = "board"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "distance"
      key_type       = "RANGE"
    }
  }

  # The player ID authorises submit and rename, so read endpoints name entries
  # by a random public entry ID instead. This index maps it back to the player
  # ID for replays and list cursors.
  global_secondary_index {
    name            = "by-entry"
    projection_type = "KEYS_ONLY"

    key_schema {
      attribute_name = "entryId"
      key_type       = "HASH"
    }
  }

  point_in_time_recovery {
    enabled = true
  }

  tags = local.paper_plane_tags

  lifecycle {
    prevent_destroy = true
  }
}

# Per-player and per-IP write counters, one item per key and window. TTL
# clears them once their window is over, so losing them costs nothing: no
# prevent_destroy.
resource "aws_dynamodb_table" "paper_plane_rate_limits" {
  name         = "paper-plane-rate-limits"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "key"

  attribute {
    name = "key"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  tags = local.paper_plane_tags
}

# Adopted: CloudFront sends its value as the `X-Origin-Verify` header (api.tf),
# so the handler only trusts `CloudFront-Viewer-Address` on requests through
# api.akli.dev (see functions/paper-plane/paper-plane-origin.ts). Secrets
# Manager generated the value; Terraform leaves it alone.
resource "aws_secretsmanager_secret" "paper_plane_origin" {
  name        = local.paper_plane_origin_secret_name
  description = "Origin header value CloudFront sends to the Paper Plane API"

  tags = local.paper_plane_tags

  lifecycle {
    prevent_destroy = true
  }
}

# --- Functions ---

module "paper_plane_handler" {
  source = "../modules/lambda-function"

  name        = "paper-plane-handler"
  description = "Paper Plane API: scores submissions and serves the leaderboard"
  filename    = "${path.module}/../../functions/dist/paper-plane-handler.zip"
  environment = {
    TABLE_NAME            = aws_dynamodb_table.paper_plane_entries.name
    RATE_LIMIT_TABLE_NAME = aws_dynamodb_table.paper_plane_rate_limits.name
    ORIGIN_SECRET_ARN     = aws_secretsmanager_secret.paper_plane_origin.arn
  }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:UpdateItem"]
        Resource = [aws_dynamodb_table.paper_plane_entries.arn, "${aws_dynamodb_table.paper_plane_entries.arn}/index/*"]
      },
      {
        Effect   = "Allow"
        Action   = "dynamodb:UpdateItem"
        Resource = aws_dynamodb_table.paper_plane_rate_limits.arn
      },
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.paper_plane_origin.arn
      },
    ]
  })

  tags = local.paper_plane_tags
}

# --- Rescore on a new core pin (README, "Paper Plane releases") ---

locals {
  paper_plane_core_version = jsondecode(file("${path.module}/../../package.json")).dependencies["@akli-dev/paper-plane"]
  paper_plane_rescore_zip  = "${path.module}/../../functions/dist/paper-plane-rescore.zip"
}

module "paper_plane_rescore" {
  source = "../modules/lambda-function"

  name        = "paper-plane-rescore"
  description = "Flies every Paper Plane entry again under the pinned physics"
  filename    = local.paper_plane_rescore_zip
  memory_size = 512
  timeout     = 900
  environment = { TABLE_NAME = aws_dynamodb_table.paper_plane_entries.name }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["dynamodb:Scan", "dynamodb:GetItem", "dynamodb:UpdateItem"]
      Resource = aws_dynamodb_table.paper_plane_entries.arn
    }]
  })

  tags = local.paper_plane_tags
}

# A new pin or new rescore code replaces this resource, which invokes the
# rescore once, after the table and the new handler are in place. Entries
# already on the pinned physics are left alone, so a rerun is harmless. A
# failed rescore fails the apply, and there is no rollback: the new handler
# stays live and applying again finishes the job.
resource "aws_lambda_invocation" "paper_plane_rescore" {
  function_name = module.paper_plane_rescore.function_name
  input         = jsonencode({})

  triggers = {
    core_version = local.paper_plane_core_version
    rescore_zip  = filebase64sha256(local.paper_plane_rescore_zip)
  }

  # The table comes first already, through the rescore function's TABLE_NAME.
  # Nothing here refers to the handler, and `function_name` waits only for the
  # function, not its role's policy, so both are named.
  depends_on = [
    module.paper_plane_handler,
    module.paper_plane_rescore,
  ]
}

# --- API ---

module "paper_plane_api" {
  source = "../modules/http-api"

  # Over the throttle, API Gateway answers 429, which the game shows as its
  # "can't load right now" state. Reads and writes share it.
  name                 = "paper-plane-api"
  throttle_rate_limit  = 20
  throttle_burst_limit = 40

  cors = {
    allow_origins = ["https://plane.akli.dev"]
    allow_methods = ["GET", "POST", "PUT"]
    allow_headers = ["Content-Type"]
  }

  functions = {
    handler = {
      function_name = module.paper_plane_handler.function_name
      invoke_arn    = module.paper_plane_handler.invoke_arn
    }
  }

  routes = {
    "POST /paper-plane/submissions"             = { function = "handler" }
    "GET /paper-plane/players/{playerId}"       = { function = "handler" }
    "PUT /paper-plane/players/{playerId}/name"  = { function = "handler" }
    "GET /paper-plane/entries"                  = { function = "handler" }
    "GET /paper-plane/entries/{entryId}/replay" = { function = "handler" }
  }

  tags = local.paper_plane_tags
}
