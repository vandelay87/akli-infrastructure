output "function_name" {
  value = aws_lambda_function.this.function_name
}

output "arn" {
  value = aws_lambda_function.this.arn
}

output "invoke_arn" {
  value = aws_lambda_function.this.invoke_arn
}

output "role_name" {
  value = aws_iam_role.this.name
}

output "log_retention_days" {
  description = "How long the function's log group keeps logs."
  value       = aws_cloudwatch_log_group.this.retention_in_days
}

output "policy" {
  description = "The execution role's inline policy (JSON), or null for none."
  value       = one(aws_iam_role_policy.this[*].policy)
}
