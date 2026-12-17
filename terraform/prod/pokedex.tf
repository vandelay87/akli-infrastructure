# Pokedex API: the adopted `pokedex-pokemon` table, read by one handler behind
# a throttled HTTP API. api.akli.dev routes /pokedex/* here.

locals {
  pokedex_tags = { Project = "pokedex" }
}

# Adopted: holds the Pokemon data.
resource "aws_dynamodb_table" "pokedex_pokemon" {
  name         = "pokedex-pokemon"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "N"
  }

  tags = local.pokedex_tags

  lifecycle {
    prevent_destroy = true
  }
}

module "pokedex_handler" {
  source = "../modules/lambda-function"

  name        = "pokedex-handler"
  description = "Pokedex API: lists Pokemon and gets one by ID"
  filename    = "${path.module}/../../functions/dist/pokedex-handler.zip"
  environment = { TABLE_NAME = aws_dynamodb_table.pokedex_pokemon.name }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["dynamodb:Scan", "dynamodb:GetItem"]
      Resource = aws_dynamodb_table.pokedex_pokemon.arn
    }]
  })

  tags = local.pokedex_tags
}

module "pokedex_api" {
  source = "../modules/http-api"

  name                 = "pokedex-api"
  throttle_rate_limit  = 20
  throttle_burst_limit = 40

  cors = {
    allow_origins = ["https://akli.dev", "https://pokedex.akli.dev"]
    allow_methods = ["GET"]
    allow_headers = ["Content-Type"]
  }

  functions = {
    handler = {
      function_name = module.pokedex_handler.function_name
      invoke_arn    = module.pokedex_handler.invoke_arn
    }
  }

  routes = {
    "GET /pokedex/pokemon"      = { function = "handler" }
    "GET /pokedex/pokemon/{id}" = { function = "handler" }
  }

  tags = local.pokedex_tags
}
