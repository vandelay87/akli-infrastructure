# Adopted: each certificate is bound to a live distribution. CloudFront only
# takes certificates from us-east-1. One certificate per hostname, no SANs or
# wildcards, except the site's, which also covers www.
locals {
  # Plus one per App Site (app_sites.tf), keyed by its subdomain.
  certificates = merge({
    site   = { domain_name = local.domain, subject_alternative_names = ["www.${local.domain}"], project = "akli-website" }
    api    = { domain_name = "api.${local.domain}", subject_alternative_names = [], project = "akli-website" }
    images = { domain_name = "images.${local.domain}", subject_alternative_names = [], project = "akli-website" }
    }, {
    for app in keys(local.app_sites) : app => {
      domain_name               = "${app}.${local.domain}"
      subject_alternative_names = []
      project                   = "akli-${app}"
    }
  })

  # Every name a certificate covers, known before any certificate is read, so
  # it can key the validation records.
  certificate_domains = toset(flatten([
    for c in local.certificates : concat([c.domain_name], c.subject_alternative_names)
  ]))

  certificate_validation_options = merge([
    for cert in aws_acm_certificate.this : {
      for o in cert.domain_validation_options : o.domain_name => o
    }
  ]...)
}

resource "aws_acm_certificate" "this" {
  for_each = local.certificates
  provider = aws.us_east_1

  domain_name               = each.value.domain_name
  subject_alternative_names = each.value.subject_alternative_names
  validation_method         = "DNS"

  tags = { Project = each.value.project }

  # A replacement must be issued before the old one is detached from its
  # distribution.
  lifecycle {
    prevent_destroy       = true
    create_before_destroy = true
  }
}

# The CNAMEs ACM checks to renew each certificate. CloudFormation created them
# with the certificates; Terraform adopts them so renewals keep working.
resource "aws_route53_record" "certificate_validation" {
  for_each = local.certificate_domains

  zone_id = aws_route53_zone.akli_dev.zone_id
  name    = local.certificate_validation_options[each.key].resource_record_name
  type    = local.certificate_validation_options[each.key].resource_record_type
  records = [local.certificate_validation_options[each.key].resource_record_value]
  ttl     = 300
}
