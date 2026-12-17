output "id" {
  value = aws_apigatewayv2_api.this.id
}

output "api_endpoint" {
  description = "https://<id>.execute-api.<region>.amazonaws.com, the origin api.akli.dev routes to."
  value       = aws_apigatewayv2_api.this.api_endpoint
}

output "execution_arn" {
  value = aws_apigatewayv2_api.this.execution_arn
}

output "throttle" {
  description = "The default stage's throttle: steady rate and burst."
  value = {
    rate_limit  = aws_apigatewayv2_stage.default.default_route_settings[0].throttling_rate_limit
    burst_limit = aws_apigatewayv2_stage.default.default_route_settings[0].throttling_burst_limit
  }
}

output "route_authorization" {
  description = "Each route's authorisation type (`NONE` or `JWT`), by route key."
  value       = { for key, route in aws_apigatewayv2_route.this : key => route.authorization_type }
}

output "jwt_authorizer" {
  description = "The JWT authoriser's issuer and audience. Null when there is none."
  value = var.jwt_authorizer == null ? null : {
    issuer   = one(aws_apigatewayv2_authorizer.jwt[0].jwt_configuration).issuer
    audience = one(aws_apigatewayv2_authorizer.jwt[0].jwt_configuration).audience
  }
}
