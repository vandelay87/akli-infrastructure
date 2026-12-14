output "state_bucket" {
  description = "Terraform state bucket, passed to `terraform init -backend-config=bucket=...`"
  value       = aws_s3_bucket.state.bucket
}

output "plan_role_arn" {
  description = "Role for pull-request plans; save as the AWS_PLAN_ROLE_ARN GitHub variable"
  value       = aws_iam_role.plan.arn
}

output "apply_role_arn" {
  description = "Role for applies on main; save as the AWS_APPLY_ROLE_ARN GitHub variable"
  value       = aws_iam_role.apply.arn
}
