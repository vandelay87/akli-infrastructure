mock_provider "aws" {
  mock_resource "aws_apigatewayv2_authorizer" {
    override_during = plan
    defaults        = { id = "jwtauth" }
  }
}

variables {
  name                 = "auth-api"
  throttle_rate_limit  = 5
  throttle_burst_limit = 10

  functions = {
    handler = { function_name = "auth-handler", invoke_arn = "arn:aws:apigateway:eu-west-2:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-west-2:123456789012:function:auth-handler/invocations" }
    admin   = { function_name = "auth-admin-handler", invoke_arn = "arn:aws:apigateway:eu-west-2:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-west-2:123456789012:function:auth-admin-handler/invocations" }
  }

  routes = {
    "POST /auth/login" = { function = "handler" }
    "GET /auth/users"  = { function = "admin", authorizer = "jwt" }
  }

  jwt_authorizer = {
    issuer   = "https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_example"
    audience = ["example-client-id"]
  }
}

run "default_stage_is_throttled_at_the_given_rate_and_burst" {
  command = plan

  assert {
    condition     = aws_apigatewayv2_stage.default.name == "$default"
    error_message = "The throttle must sit on the default stage."
  }

  assert {
    condition     = aws_apigatewayv2_stage.default.default_route_settings[0].throttling_rate_limit == 5
    error_message = "The default stage must be throttled at the given rate."
  }

  assert {
    condition     = aws_apigatewayv2_stage.default.default_route_settings[0].throttling_burst_limit == 10
    error_message = "The default stage must be throttled at the given burst."
  }
}

run "jwt_routes_attach_the_authoriser_and_others_stay_open" {
  command = plan

  assert {
    condition     = aws_apigatewayv2_route.this["GET /auth/users"].authorization_type == "JWT"
    error_message = "A route with authorizer = jwt must use JWT authorisation."
  }

  assert {
    condition     = aws_apigatewayv2_route.this["GET /auth/users"].authorizer_id == "jwtauth"
    error_message = "A route with authorizer = jwt must point at the module's JWT authoriser."
  }

  assert {
    condition     = aws_apigatewayv2_route.this["POST /auth/login"].authorization_type == "NONE"
    error_message = "A route without an authoriser must stay open."
  }
}

run "jwt_route_without_an_authoriser_is_rejected" {
  command = plan

  variables {
    jwt_authorizer = null
  }

  expect_failures = [var.routes]
}

run "an_unthrottled_stage_is_rejected" {
  command = plan

  variables {
    throttle_rate_limit = 0
  }

  expect_failures = [var.throttle_rate_limit]
}
