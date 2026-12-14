variable "name" {
  description = "Function name, `<service>-<purpose>` (e.g. `auth-handler`). Also names its role and log group."
  type        = string
}

variable "description" {
  description = "Function description."
  type        = string
  default     = null
}

variable "filename" {
  description = "Path to the built zip in functions/dist/."
  type        = string
}

variable "handler" {
  description = "Handler entry point inside the zip."
  type        = string
  default     = "index.handler"
}

variable "memory_size" {
  description = "Memory in MB."
  type        = number
  default     = 256
}

variable "timeout" {
  description = "Timeout in seconds."
  type        = number
  default     = 10
}

variable "environment" {
  description = "Environment variables."
  type        = map(string)
  default     = {}
}

variable "policy" {
  description = "Least-privilege inline policy (JSON) for the execution role, on top of writing to its own log group. Null for none."
  type        = string
  default     = null
}

variable "log_retention_days" {
  description = "How long the function's logs are kept."
  type        = number
  default     = 30
}

variable "tags" {
  description = "Tags on every resource, on top of the provider's default_tags (e.g. `{ Project = \"auth\" }`)."
  type        = map(string)
  default     = {}
}
