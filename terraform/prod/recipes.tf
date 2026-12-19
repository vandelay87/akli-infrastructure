# Recipes API: the adopted `recipes` table and recipe-images bucket, four
# functions (CRUD, image upload URL, image resizer, image cleanup) and a
# throttled HTTP API with a JWT authoriser against the adopted user pool.
# api.akli.dev routes /recipes/* and /me/* here; images.akli.dev serves the
# bucket's `recipes/*`.

locals {
  recipes_tags = { Project = "recipes" }

  recipe_images_bucket_name = "akli-recipe-images-${local.account_id}-eu-west-2"
}

# --- Adopted: the recipes ---

resource "aws_dynamodb_table" "recipes" {
  name         = "recipes"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }

  attribute {
    name = "status"
    type = "S"
  }

  attribute {
    name = "authorId"
    type = "S"
  }

  attribute {
    name = "createdAt"
    type = "S"
  }

  attribute {
    name = "slug"
    type = "S"
  }

  global_secondary_index {
    name            = "status-createdAt-index"
    projection_type = "ALL"

    key_schema {
      attribute_name = "status"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "createdAt"
      key_type       = "RANGE"
    }
  }

  global_secondary_index {
    name            = "authorId-createdAt-index"
    projection_type = "ALL"

    key_schema {
      attribute_name = "authorId"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "createdAt"
      key_type       = "RANGE"
    }
  }

  global_secondary_index {
    name            = "slug-index"
    projection_type = "KEYS_ONLY"

    key_schema {
      attribute_name = "slug"
      key_type       = "HASH"
    }
  }

  # Drafts nobody finishes expire.
  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }

  # Removed rows go to the image cleanup (ADR 0004).
  stream_enabled   = true
  stream_view_type = "OLD_IMAGE"

  tags = local.recipes_tags

  lifecycle {
    prevent_destroy = true
  }
}

# --- Adopted: the recipe images; their URLs point into this bucket ---

resource "aws_s3_bucket" "recipe_images" {
  bucket = local.recipe_images_bucket_name

  tags = local.recipes_tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id

  rule {
    # As AWS set it on the live bucket: no customer-provided keys.
    blocked_encryption_types = ["SSE-C"]

    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id

  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

# The browser PUTs the original image straight here, on a presigned URL.
resource "aws_s3_bucket_cors_configuration" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id

  cors_rule {
    allowed_methods = ["PUT"]
    allowed_origins = ["https://${local.domain}"]
    allowed_headers = ["*"]
  }
}

resource "aws_s3_bucket_policy" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.recipe_images.arn, "${aws_s3_bucket.recipe_images.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        # GetObject only: a missing key is a 403, which images.akli.dev turns
        # into its 404 page. Only the images distribution may read.
        Sid       = "AllowImagesDistributionRead"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.recipe_images.arn}/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.images.arn } }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.recipe_images]
}

# --- Functions ---

# All three read and write the same table and bucket.
locals {
  recipes_environment = {
    TABLE_NAME        = aws_dynamodb_table.recipes.name
    IMAGE_BUCKET_NAME = aws_s3_bucket.recipe_images.id
  }
}

module "recipes_handler" {
  source = "../modules/lambda-function"

  name        = "recipes-handler"
  description = "Recipes API: list, read, draft, edit, publish and delete recipes"
  filename    = "${path.module}/../../functions/dist/recipe-handler.zip"

  environment = local.recipes_environment

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:Query",
          "dynamodb:Scan",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
        ]
        Resource = [aws_dynamodb_table.recipes.arn, "${aws_dynamodb_table.recipes.arn}/index/*"]
      },
      {
        # An edit that drops an image deletes its variants.
        Effect   = "Allow"
        Action   = "s3:DeleteObject"
        Resource = "${aws_s3_bucket.recipe_images.arn}/*"
      },
    ]
  })

  tags = local.recipes_tags
}

module "recipes_image_handler" {
  source = "../modules/lambda-function"

  name        = "recipes-image-handler"
  description = "Recipes API: presigned upload URLs for recipe images"
  filename    = "${path.module}/../../functions/dist/recipe-image-handler.zip"

  environment = local.recipes_environment

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Signs the browser's PUT, so the URL carries this role's access.
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${aws_s3_bucket.recipe_images.arn}/*"
      },
      {
        # Reads the recipe and records the upload in progress.
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:UpdateItem"]
        Resource = aws_dynamodb_table.recipes.arn
      },
    ]
  })

  tags = local.recipes_tags
}

# Bundles sharp's linux-arm64 binary (functions/build.ts), so no Docker.
module "recipes_image_resizer" {
  source = "../modules/lambda-function"

  name        = "recipes-image-resizer"
  description = "Resizes uploaded recipe images into webp variants"
  filename    = "${path.module}/../../functions/dist/image-resizer.zip"
  memory_size = 512
  timeout     = 30

  environment = local.recipes_environment

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Reads the upload, writes the variants, deletes the upload (and the variants when the recipe is gone).
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.recipe_images.arn}/*"
      },
      {
        # Reads the recipe holding the slug and stamps the processed image.
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:UpdateItem"]
        Resource = aws_dynamodb_table.recipes.arn
      },
      {
        Effect   = "Allow"
        Action   = "dynamodb:Query"
        Resource = "${aws_dynamodb_table.recipes.arn}/index/slug-index"
      },
    ]
  })

  tags = local.recipes_tags
}

resource "aws_lambda_permission" "recipes_image_resizer_s3" {
  statement_id   = "recipe-images-bucket"
  action         = "lambda:InvokeFunction"
  function_name  = module.recipes_image_resizer.function_name
  principal      = "s3.amazonaws.com"
  source_arn     = aws_s3_bucket.recipe_images.arn
  source_account = local.account_id
}

# Sends new uploads to the resizer.
resource "aws_s3_bucket_notification" "recipe_images" {
  bucket = aws_s3_bucket.recipe_images.id

  lambda_function {
    lambda_function_arn = module.recipes_image_resizer.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "uploads/"
  }

  # S3 checks it may invoke the function before saving the notification.
  depends_on = [aws_lambda_permission.recipes_image_resizer_s3]
}

# Every removed row, deleted or expired, has its slug's images deleted here
# (ADR 0004). Deleting a recipe only removes the row.
module "recipes_image_cleanup" {
  source = "../modules/lambda-function"

  name        = "recipes-image-cleanup"
  description = "Deletes the images of recipes removed from the recipes table"
  filename    = "${path.module}/../../functions/dist/recipe-image-cleanup.zip"
  timeout     = 60

  environment = { IMAGE_BUCKET_NAME = aws_s3_bucket.recipe_images.id }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:DescribeStream", "dynamodb:GetRecords", "dynamodb:GetShardIterator", "dynamodb:ListStreams"]
        Resource = "${aws_dynamodb_table.recipes.arn}/stream/*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.recipe_images.arn
      },
      {
        Effect   = "Allow"
        Action   = "s3:DeleteObject"
        Resource = ["${aws_s3_bucket.recipe_images.arn}/recipes/*", "${aws_s3_bucket.recipe_images.arn}/uploads/recipes/*"]
      },
      {
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.recipes_image_cleanup_failures.arn
      },
    ]
  })

  tags = local.recipes_tags
}

# Removals whose cleanup still fails after the retries.
resource "aws_sqs_queue" "recipes_image_cleanup_failures" {
  name                      = "recipes-image-cleanup-failures"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true

  tags = local.recipes_tags
}

resource "aws_lambda_event_source_mapping" "recipes_image_cleanup" {
  event_source_arn  = aws_dynamodb_table.recipes.stream_arn
  function_name     = module.recipes_image_cleanup.function_name
  starting_position = "LATEST"

  filter_criteria {
    filter {
      pattern = jsonencode({ eventName = ["REMOVE"] })
    }
  }

  maximum_retry_attempts         = 3
  bisect_batch_on_function_error = true

  destination_config {
    on_failure {
      destination_arn = aws_sqs_queue.recipes_image_cleanup_failures.arn
    }
  }

  tags = local.recipes_tags

  # AWS checks the role can read the stream and send to the queue on create.
  depends_on = [module.recipes_image_cleanup]
}

# --- API ---

module "recipes_api" {
  source = "../modules/http-api"

  name                 = "recipes-api"
  throttle_rate_limit  = 20
  throttle_burst_limit = 40

  cors = {
    allow_origins = ["https://${local.domain}"]
    allow_methods = ["GET", "POST", "PUT", "PATCH", "DELETE"]
    allow_headers = ["Content-Type", "Authorization"]
  }

  functions = {
    handler = {
      function_name = module.recipes_handler.function_name
      invoke_arn    = module.recipes_handler.invoke_arn
    }
    image = {
      function_name = module.recipes_image_handler.function_name
      invoke_arn    = module.recipes_image_handler.invoke_arn
    }
  }

  routes = {
    "GET /recipes"                    = { function = "handler" }
    "GET /recipes/{slug}"             = { function = "handler" }
    "GET /recipes/tags"               = { function = "handler" }
    "GET /me/recipes"                 = { function = "handler", authorizer = "jwt" }
    "GET /recipes/admin"              = { function = "handler", authorizer = "jwt" }
    "GET /recipes/admin/{id}"         = { function = "handler", authorizer = "jwt" }
    "POST /recipes/drafts"            = { function = "handler", authorizer = "jwt" }
    "PATCH /recipes/{id}"             = { function = "handler", authorizer = "jwt" }
    "PATCH /recipes/{id}/publish"     = { function = "handler", authorizer = "jwt" }
    "PATCH /recipes/{id}/unpublish"   = { function = "handler", authorizer = "jwt" }
    "DELETE /recipes/{id}"            = { function = "handler", authorizer = "jwt" }
    "POST /recipes/images/upload-url" = { function = "image", authorizer = "jwt" }
  }

  jwt_authorizer = {
    issuer   = "https://${aws_cognito_user_pool.auth.endpoint}"
    audience = [aws_cognito_user_pool_client.auth.id]
  }

  tags = local.recipes_tags
}
