provider "aws" {
  region = "eu-west-2"

  default_tags {
    tags = {
      Owner       = "Akli"
      CostCenter  = "Website"
      Environment = "production"
      ManagedBy   = "Terraform"
      Project     = "akli-infrastructure"
    }
  }
}
