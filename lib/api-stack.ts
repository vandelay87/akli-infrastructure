import type { StackProps } from 'aws-cdk-lib';
import { CfnOutput, Duration, Fn, SecretValue, Stack } from 'aws-cdk-lib'
import type * as certificatemanager from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import type { Construct } from 'constructs'
import { createCachePolicy, createSecurityHeadersPolicy } from './cdn-policies'
import { applyStackTags, retain } from './utils'

const API_DOMAIN_NAME = 'api.akli.dev'

interface ApiStackProps extends StackProps {
  hostedZone: route53.IHostedZone
  apiCertificate: certificatemanager.ICertificate
  pokedexApiUrl: string
  authApiUrl: string
  recipeApiUrl: string
  paperPlaneApiUrl: string
  /** Secrets Manager secret CloudFront sends to the Paper Plane API as `X-Origin-Verify`. */
  paperPlaneOriginSecretName: string
}

/**
 * Shared API stack for api.akli.dev.
 * Creates a CloudFront distribution that routes to individual API origins
 * via cache behaviours. Future APIs add their own behaviour here.
 */
export class ApiStack extends Stack {
  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props)

    const { hostedZone, apiCertificate, pokedexApiUrl, authApiUrl, recipeApiUrl, paperPlaneApiUrl, paperPlaneOriginSecretName } = props

    // Extract the domain from the API Gateway URL (strip "https://")
    const pokedexApiDomain = Fn.select(2, Fn.split('/', pokedexApiUrl))

    const pokedexOrigin = new origins.HttpOrigin(pokedexApiDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
    })

    // Auth API origin
    const authApiDomain = Fn.select(2, Fn.split('/', authApiUrl))

    const authOrigin = new origins.HttpOrigin(authApiDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
    })

    // Recipe API origin
    const recipeApiDomain = Fn.select(2, Fn.split('/', recipeApiUrl))

    const recipeOrigin = new origins.HttpOrigin(recipeApiDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
    })

    // Paper Plane leaderboard API origin
    const paperPlaneApiDomain = Fn.select(2, Fn.split('/', paperPlaneApiUrl))

    // Proves to the handler that a request came through api.akli.dev (see
    // functions/paper-plane/paper-plane-origin.ts). A dynamic reference CloudFormation
    // resolves at deploy, so the template never holds the secret itself.
    const paperPlaneOrigin = new origins.HttpOrigin(paperPlaneApiDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      customHeaders: {
        'X-Origin-Verify': SecretValue.secretsManager(paperPlaneOriginSecretName).unsafeUnwrap(),
      },
    })

    // Cache policy: 5-minute TTL, forward all query strings
    const apiCachePolicy = createCachePolicy(this, 'ApiCachePolicy', {
      cachePolicyName: 'ApiCachePolicy',
      defaultTtl: Duration.minutes(5),
    })

    // Paper Plane top list: a short TTL caps what repeated reads cost, at the
    // price of a new best taking up to 30 s to show in the list. Only `cursor`
    // keys a page (the handler reads nothing else), so made-up parameters
    // can't skip the cache. Origin is in the key because API Gateway only adds
    // CORS headers when Origin matches plane.akli.dev, so a response cached
    // for a request without it must not reach the game.
    const paperPlaneListCachePolicy = new cloudfront.CachePolicy(this, 'PaperPlaneListCachePolicy', {
      cachePolicyName: 'PaperPlaneListCachePolicy',
      defaultTtl: Duration.seconds(30),
      maxTtl: Duration.seconds(30),
      minTtl: Duration.seconds(0),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.allowList('cursor'),
      headerBehavior: cloudfront.CacheHeaderBehavior.allowList('Origin'),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    })

    // Public recipe reads: a short TTL caps what repeated reads cost, at the
    // price of a publish or unpublish taking up to 60 s to show. No public
    // read uses a query string, so none is in the key and made-up parameters
    // can't skip the cache (origin requests still carry them). Origin is in
    // the key because API Gateway only adds CORS headers when Origin matches
    // akli.dev, so a response cached for the SSR fetch, which sends none,
    // must not reach the browser. Authorization stays out of the key: public
    // reads ignore it, and AllViewerExceptHostHeader forwards it regardless.
    const recipeReadCachePolicy = new cloudfront.CachePolicy(this, 'RecipeReadCachePolicy', {
      cachePolicyName: 'RecipeReadCachePolicy',
      defaultTtl: Duration.seconds(60),
      maxTtl: Duration.seconds(60),
      minTtl: Duration.seconds(0),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.allowList('Origin'),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    })

    // Origin request policy to forward Host header to API Gateway
    const apiOriginRequestPolicy = new cloudfront.OriginRequestPolicy(this, 'ApiOriginRequestPolicy', {
      originRequestPolicyName: 'ApiOriginRequestPolicy',
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.all(),
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.none(),
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.none(),
    })

    const securityHeadersPolicy = createSecurityHeadersPolicy(this)

    // CloudFront distribution for api.akli.dev
    const distribution = new cloudfront.Distribution(this, 'ApiDistribution', {
      domainNames: [API_DOMAIN_NAME],
      certificate: apiCertificate,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        // Default behaviour returns 403 — no default API endpoint
        origin: pokedexOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        responseHeadersPolicy: securityHeadersPolicy,
      },
      additionalBehaviors: {
        '/pokedex/*': {
          origin: pokedexOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: apiCachePolicy,
          originRequestPolicy: apiOriginRequestPolicy,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          compress: true,
        },
        '/auth/*': {
          origin: authOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          // AllViewerExceptHostHeader forwards all viewer headers (including Authorization) except Host
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
        },
        '/me/*': {
          origin: recipeOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
        },
        // GET /recipes/admin and /recipes/admin/{id} need a login, so they
        // are never cached. Listed before /recipes/*, which would otherwise
        // match them first and serve one admin's response to anyone
        '/recipes/admin*': {
          origin: recipeOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
        },
        // Public reads (list, tags, one recipe by slug) come from the edge
        // cache. Writes share these paths: CloudFront never caches them, and
        // AllViewerExceptHostHeader still forwards their Authorization header
        '/recipes': {
          origin: recipeOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: recipeReadCachePolicy,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
        },
        '/recipes/*': {
          origin: recipeOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: recipeReadCachePolicy,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
        },
        // The top list only (not /paper-plane/entries/*). Listed before
        // /paper-plane/*, which would otherwise match it first
        '/paper-plane/entries': {
          origin: paperPlaneOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: paperPlaneListCachePolicy,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          compress: true,
        },
        // Submissions and renames write, a player's entry changes with every
        // new best, and replays are out of scope, so nothing else is cached
        '/paper-plane/*': {
          origin: paperPlaneOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeadersPolicy,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: true,
        },
      },
    })

    // Route 53 A record: api.akli.dev → CloudFront distribution
    const apiRecord = new route53.ARecord(this, 'ApiAliasRecord', {
      zone: hostedZone,
      recordName: 'api',
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
    })

    // Adopted by Terraform (spec 0001), so the cutover's stack delete leaves them.
    retain(distribution, apiRecord)

    new CfnOutput(this, 'ApiDistributionId', {
      value: distribution.distributionId,
      description: 'API CloudFront distribution ID',
    })

    new CfnOutput(this, 'ApiUrl', {
      value: `https://${API_DOMAIN_NAME}`,
      description: 'API URL',
    })

    applyStackTags(this, props)
  }
}
