mock_provider "aws" {}

variables {
  name     = "auth-handler"
  filename = "tests/fixtures/handler.zip"
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "dynamodb:GetItem", Resource = "*" }]
  })
}

run "runs_node_24_on_arm64" {
  command = plan

  assert {
    condition     = aws_lambda_function.this.runtime == "nodejs24.x"
    error_message = "Functions must run on nodejs24.x."
  }

  assert {
    condition     = aws_lambda_function.this.architectures == tolist(["arm64"])
    error_message = "Functions must run on arm64."
  }
}

run "log_group_matches_the_function_and_keeps_30_days_by_default" {
  command = plan

  assert {
    condition     = aws_cloudwatch_log_group.this.name == "/aws/lambda/auth-handler"
    error_message = "The log group must be the one Lambda writes to for this function."
  }

  assert {
    condition     = aws_cloudwatch_log_group.this.retention_in_days == 30
    error_message = "Logs must expire after 30 days unless told otherwise."
  }
}

run "log_retention_is_configurable" {
  command = plan

  variables {
    log_retention_days = 90
  }

  assert {
    condition     = aws_cloudwatch_log_group.this.retention_in_days == 90
    error_message = "The log group must keep the requested retention."
  }
}

run "execution_role_carries_the_policy_passed_in" {
  command = plan

  assert {
    condition     = jsondecode(aws_iam_role_policy.this[0].policy).Statement[0].Action == "dynamodb:GetItem"
    error_message = "The execution role must carry the inline policy passed in."
  }
}

run "tags_reach_the_function_role_and_log_group" {
  command = plan

  variables {
    tags = { Project = "auth" }
  }

  assert {
    condition = alltrue([
      aws_lambda_function.this.tags.Project == "auth",
      aws_iam_role.this.tags.Project == "auth",
      aws_cloudwatch_log_group.this.tags.Project == "auth",
    ])
    error_message = "The caller's Project tag must reach the function's resources."
  }
}
