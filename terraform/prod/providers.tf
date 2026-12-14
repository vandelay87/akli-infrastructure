# Everything runs in eu-west-2 except the CloudFront certificates, which must
# live in us-east-1 and go through the `aws.us_east_1` alias.
locals {
  default_tags = {
    Owner       = "Akli"
    CostCenter  = "Website"
    Environment = "production"
    ManagedBy   = "Terraform"
  }
}

provider "aws" {
  region = "eu-west-2"

  default_tags {
    tags = local.default_tags
  }
}

provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = local.default_tags
  }
}
