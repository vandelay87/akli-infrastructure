variable "name" {
  description = "API name, `<service>-api` (e.g. `auth-api`)."
  type        = string
}

# No defaults: every HTTP API is throttled, and the caller says how hard. The
# stage throttle also caps direct execute-api calls that skip CloudFront.
variable "throttle_rate_limit" {
  description = "Steady requests per second the default stage allows before answering 429."
  type        = number

  validation {
    condition     = var.throttle_rate_limit > 0
    error_message = "The default stage must be throttled: throttle_rate_limit must be above 0."
  }
}

variable "throttle_burst_limit" {
  description = "Requests the default stage allows at once above the steady rate."
  type        = number

  validation {
    condition     = var.throttle_burst_limit > 0
    error_message = "The default stage must be throttled: throttle_burst_limit must be above 0."
  }
}

variable "cors" {
  description = "CORS preflight configuration. Null for none."
  type = object({
    allow_origins = list(string)
    allow_methods = list(string)
    allow_headers = optional(list(string), [])
  })
  default = null
}

variable "functions" {
  description = "Functions the routes integrate with, by a short key the routes refer to. One integration and one invoke permission per function."
  type = map(object({
    function_name = string
    invoke_arn    = string
  }))
}

variable "routes" {
  description = "Routes by route key (e.g. `GET /auth/users`): the `functions` key to send them to, and `jwt` to require the JWT authoriser."
  type = map(object({
    function   = string
    authorizer = optional(string, "none")
  }))

  validation {
    condition     = alltrue([for r in values(var.routes) : contains(["none", "jwt"], r.authorizer)])
    error_message = "A route's authorizer must be \"none\" or \"jwt\"."
  }

  validation {
    condition     = alltrue([for r in values(var.routes) : contains(keys(var.functions), r.function)])
    error_message = "Every route must name a key of `functions`."
  }

  validation {
    condition     = var.jwt_authorizer != null || alltrue([for r in values(var.routes) : r.authorizer != "jwt"])
    error_message = "A route asks for the JWT authoriser, but jwt_authorizer is not set."
  }
}

variable "jwt_authorizer" {
  description = "JWT authoriser for routes with `authorizer = \"jwt\"`. Null for none."
  type = object({
    name     = optional(string, "cognito-jwt")
    issuer   = string
    audience = list(string)
  })
  default = null
}

variable "tags" {
  description = "Tags on every resource, on top of the provider's default_tags (e.g. `{ Project = \"auth\" }`)."
  type        = map(string)
  default     = {}
}
