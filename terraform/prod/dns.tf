# Adopted: a new zone would mean new nameservers at the registrar. Each
# service's records live beside the service; this file holds only the zone.
resource "aws_route53_zone" "akli_dev" {
  name = local.domain

  # The adopted zone has no comment. Without this the provider's default, "Managed by
  # Terraform", would show as a change on every plan.
  comment = ""

  tags = { Project = "akli-website" }

  lifecycle {
    prevent_destroy = true
  }
}
