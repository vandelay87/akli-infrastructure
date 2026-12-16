output "bucket_name" {
  value = aws_s3_bucket.this.bucket
}

output "distribution_id" {
  value = aws_cloudfront_distribution.this.id
}

output "deploy_role_arn" {
  value = aws_iam_role.deploy.arn
}

output "frame_option" {
  description = "The X-Frame-Options value the distribution sends."
  value       = aws_cloudfront_response_headers_policy.this.security_headers_config[0].frame_options[0].frame_option
}

output "deploy_role" {
  description = "The Deploy Role's name, trust policy and its one inline policy, as JSON."
  value = {
    name               = aws_iam_role.deploy.name
    assume_role_policy = aws_iam_role.deploy.assume_role_policy
    policy             = aws_iam_role_policy.deploy.policy
  }
}
