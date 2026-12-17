import type { StackProps } from 'aws-cdk-lib';
import { Stack } from 'aws-cdk-lib'
import * as certificatemanager from 'aws-cdk-lib/aws-certificatemanager'
import * as route53 from 'aws-cdk-lib/aws-route53'
import type { Construct } from 'constructs'
import { retain } from './utils'

const DOMAIN_NAME = 'akli.dev'
const WWW_DOMAIN_NAME = `www.${DOMAIN_NAME}`
const API_DOMAIN_NAME = `api.${DOMAIN_NAME}`
const IMAGES_DOMAIN_NAME = `images.${DOMAIN_NAME}`
const POKEDEX_DOMAIN_NAME = `pokedex.${DOMAIN_NAME}`
const SANDBOX_DOMAIN_NAME = `sandbox.${DOMAIN_NAME}`
const STORYBOOK_DOMAIN_NAME = `storybook.${DOMAIN_NAME}`
const PAPER_PLANE_DOMAIN_NAME = `plane.${DOMAIN_NAME}`

/**
 * Separate stack for ACM certificates and Route 53 hosted zone.
 * Must be deployed to us-east-1 because CloudFront only accepts certificates
 * from that region.
 */
export class CertificateStack extends Stack {
  public readonly hostedZone: route53.HostedZone
  public readonly certificate: certificatemanager.Certificate
  public readonly apiCertificate: certificatemanager.Certificate
  public readonly imagesCertificate: certificatemanager.Certificate
  public readonly pokedexCertificate: certificatemanager.Certificate
  public readonly sandboxCertificate: certificatemanager.Certificate
  public readonly storybookCertificate: certificatemanager.Certificate
  public readonly paperPlaneCertificate: certificatemanager.Certificate

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props)

    this.hostedZone = new route53.HostedZone(this, 'HostedZone', {
      zoneName: DOMAIN_NAME,
    })

    // Site certificate for akli.dev and www.akli.dev — used by AkliInfrastructureStack
    this.certificate = new certificatemanager.Certificate(this, 'SiteCert', {
      domainName: DOMAIN_NAME,
      subjectAlternativeNames: [WWW_DOMAIN_NAME],
      validation: certificatemanager.CertificateValidation.fromDns(this.hostedZone),
    })

    // Separate certificate for api.akli.dev — avoids replacing the site cert which would break cross-stack exports
    this.apiCertificate = this.dnsValidatedCertificate('ApiCert', API_DOMAIN_NAME)

    // Separate certificate for images.akli.dev — avoids replacing the site cert which would break cross-stack exports
    this.imagesCertificate = this.dnsValidatedCertificate('ImagesCert', IMAGES_DOMAIN_NAME)

    // Per-app subdomain certificates — keep the one-cert-per-subdomain convention rather than a SAN/wildcard
    this.pokedexCertificate = this.dnsValidatedCertificate('PokedexCert', POKEDEX_DOMAIN_NAME)

    this.sandboxCertificate = this.dnsValidatedCertificate('SandboxCert', SANDBOX_DOMAIN_NAME)

    this.storybookCertificate = this.dnsValidatedCertificate('StorybookCert', STORYBOOK_DOMAIN_NAME)

    this.paperPlaneCertificate = this.dnsValidatedCertificate('PaperPlaneCert', PAPER_PLANE_DOMAIN_NAME)

    // Adopted by Terraform (spec 0001). Retaining a certificate also keeps
    // its DNS validation record.
    retain(
      this.hostedZone,
      this.certificate,
      this.apiCertificate,
      this.imagesCertificate,
      this.pokedexCertificate,
      this.sandboxCertificate,
      this.storybookCertificate,
      this.paperPlaneCertificate,
    )
  }

  private dnsValidatedCertificate(id: string, domainName: string) {
    return new certificatemanager.Certificate(this, id, {
      domainName,
      validation: certificatemanager.CertificateValidation.fromDns(this.hostedZone),
    })
  }
}
