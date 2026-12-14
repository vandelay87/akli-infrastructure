variable "name" {
  description = "App name (e.g. `pokedex`). Names the recreated CloudFront policies and OAC."
  type        = string
}

variable "bucket_name" {
  description = "The app's own bucket, `akli-<app>-<account>`."
  type        = string
}

variable "domain_name" {
  description = "The App Site's hostname (e.g. `pokedex.akli.dev`)."
  type        = string
}

variable "zone_id" {
  description = "Hosted zone for the A/AAAA records."
  type        = string
}

variable "certificate_arn" {
  description = "us-east-1 ACM certificate for `domain_name`."
  type        = string
}

variable "frame_option" {
  description = "X-Frame-Options. Storybook needs SAMEORIGIN, since its manager UI frames its own iframe.html."
  type        = string
  default     = "DENY"

  validation {
    condition     = contains(["DENY", "SAMEORIGIN"], var.frame_option)
    error_message = "frame_option must be DENY or SAMEORIGIN."
  }
}

variable "deploy_role_name" {
  description = "Name of the app repo's Deploy Role (e.g. `pokedex-deploy`)."
  type        = string
}

variable "deploy_role_description" {
  description = "The Deploy Role's description. The role is adopted, so this must match the live one exactly, or every plan shows a change."
  type        = string
}

variable "github_sub" {
  description = "The exact GitHub OIDC `sub` claim the Deploy Role trusts. Some repos use the ID-embedded format, so check it with `gh api repos/<owner>/<repo>/actions/oidc/customization/sub` rather than guessing."
  type        = string
}

variable "github_oidc_provider_arn" {
  description = "The account's GitHub OIDC provider."
  type        = string
}

variable "tags" {
  description = "Tags on every resource, on top of the provider's default_tags (e.g. `{ Project = \"auth\" }`)."
  type        = map(string)
  default     = {}
}
