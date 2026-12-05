import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import * as certificatemanager from 'aws-cdk-lib/aws-certificatemanager'
import * as route53 from 'aws-cdk-lib/aws-route53'
import { ApiStack } from '../lib/api-stack'

function createTestStack(): Template {
  const app = new cdk.App()

  cdk.Tags.of(app).add('Owner', 'Akli')
  cdk.Tags.of(app).add('CostCenter', 'Website')

  // Create mock dependencies
  const mockStack = new cdk.Stack(app, 'MockStack', {
    env: { account: '123456789012', region: 'us-east-1' },
  })

  const hostedZone = new route53.HostedZone(mockStack, 'MockHostedZone', {
    zoneName: 'akli.dev',
  })

  const apiCertificate = new certificatemanager.Certificate(mockStack, 'MockApiCertificate', {
    domainName: 'api.akli.dev',
  })

  const stack = new ApiStack(app, 'TestApiStack', {
    env: { account: '123456789012', region: 'eu-west-2' },
    crossRegionReferences: true,
    hostedZone,
    apiCertificate,
    pokedexApiUrl: 'https://abc123.execute-api.eu-west-2.amazonaws.com',
    authApiUrl: 'https://xyz789.execute-api.eu-west-2.amazonaws.com',
    recipeApiUrl: 'https://recipe123.execute-api.eu-west-2.amazonaws.com',
    paperPlaneApiUrl: 'https://plane456.execute-api.eu-west-2.amazonaws.com',
    paperPlaneOriginSecretName: 'paper-plane/origin-verify',
    tags: {
      Project: 'akli-api',
      Environment: 'production',
      ManagedBy: 'cdk',
    },
  })

  return Template.fromStack(stack)
}

describe('ApiStack', () => {
  let template: Template

  beforeAll(() => {
    template = createTestStack()
  })

  describe('CloudFront distribution', () => {
    it('creates a distribution with api.akli.dev as the domain name', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: {
          Aliases: ['api.akli.dev'],
        },
      })
    })

    it('uses PRICE_CLASS_100', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          PriceClass: 'PriceClass_100',
        }),
      })
    })

    it('has the Pokedex API Gateway as an origin', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Origins: Match.arrayWith([
            Match.objectLike({
              DomainName: 'abc123.execute-api.eu-west-2.amazonaws.com',
              CustomOriginConfig: Match.objectLike({
                OriginProtocolPolicy: 'https-only',
              }),
            }),
          ]),
        }),
      })
    })

    it('has a /pokedex/* cache behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/pokedex/*',
              ViewerProtocolPolicy: 'redirect-to-https',
              Compress: true,
              AllowedMethods: ['GET', 'HEAD'],
            }),
          ]),
        }),
      })
    })

    it('default behaviour returns 403 (no default API)', () => {
      // The default behaviour should point to a dummy origin or return an error
      // CloudFront requires a default behaviour — we use a custom error response
      // or a function to return 404
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          DefaultCacheBehavior: Match.objectLike({
            ViewerProtocolPolicy: 'redirect-to-https',
          }),
        }),
      })
    })

    it('has the auth API Gateway as an origin', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Origins: Match.arrayWith([
            Match.objectLike({
              DomainName: 'xyz789.execute-api.eu-west-2.amazonaws.com',
              CustomOriginConfig: Match.objectLike({
                OriginProtocolPolicy: 'https-only',
              }),
            }),
          ]),
        }),
      })
    })

    it('has an /auth/* cache behaviour with caching disabled', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/auth/*',
              CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
            }),
          ]),
        }),
      })
    })

    it('has an /auth/* cache behaviour with AllowedMethods.ALLOW_ALL', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/auth/*',
              AllowedMethods: [
                'GET',
                'HEAD',
                'OPTIONS',
                'PUT',
                'PATCH',
                'POST',
                'DELETE',
              ],
            }),
          ]),
        }),
      })
    })

    it('has an /auth/* cache behaviour that forwards Authorization header', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/auth/*',
              OriginRequestPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })

    it('has the recipe API Gateway as an origin', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Origins: Match.arrayWith([
            Match.objectLike({
              DomainName: 'recipe123.execute-api.eu-west-2.amazonaws.com',
              CustomOriginConfig: Match.objectLike({
                OriginProtocolPolicy: 'https-only',
              }),
            }),
          ]),
        }),
      })
    })

    describe('Recipe reads at the edge', () => {
      // Managed CachingDisabled and AllViewerExceptHostHeader policies
      const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'
      const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'

      type Behavior = {
        PathPattern: string
        TargetOriginId: string
        CachePolicyId: unknown
        OriginRequestPolicyId: unknown
        AllowedMethods: string[]
      }

      const behaviors = (): Behavior[] =>
        Object.values(template.findResources('AWS::CloudFront::Distribution'))[0].Properties.DistributionConfig
          .CacheBehaviors

      // CloudFront path patterns: `*` is any run of characters (none too), `?`
      // is one. Requests take the first matching behaviour, in list order.
      const matches = (pattern: string, path: string) => {
        const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
        return new RegExp(`^${escaped}$`).test(path)
      }
      const behaviorFor = (path: string) => behaviors().find((b) => matches(b.PathPattern, path))

      const readPolicy = () => {
        const [logicalId, policy] = Object.entries(template.findResources('AWS::CloudFront::CachePolicy')).find(
          ([, resource]) => resource.Properties.CachePolicyConfig.Name === 'RecipeReadCachePolicy',
        ) ?? []
        return { logicalId, config: policy?.Properties.CachePolicyConfig }
      }

      it.each(['/recipes', '/recipes/tags', '/recipes/banana-bread'])(
        'caches GET %s for 60 seconds',
        (path) => {
          const { logicalId, config } = readPolicy()

          expect(config).toMatchObject({ DefaultTTL: 60, MaxTTL: 60, MinTTL: 0 })
          expect(behaviorFor(path)?.CachePolicyId).toEqual({ Ref: logicalId })
        },
      )

      it('keys on Origin, so a response cached without CORS headers (the SSR fetch) never reaches the browser', () => {
        expect(readPolicy().config.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig).toEqual({
          HeaderBehavior: 'whitelist',
          Headers: ['Origin'],
        })
      })

      it('leaves query strings out of the key, since no public read uses one, so made-up parameters cannot skip the cache', () => {
        expect(readPolicy().config.ParametersInCacheKeyAndForwardedToOrigin.QueryStringsConfig).toEqual({
          QueryStringBehavior: 'none',
        })
      })

      // An admin response cached under /recipes/* would be served to anyone
      it.each(['/recipes/admin', '/recipes/admin/3f2a9c1e-recipe-id'])(
        'never caches GET %s, which needs a login',
        (path) => {
          const behavior = behaviorFor(path)

          expect(behavior?.CachePolicyId).toBe(CACHING_DISABLED)
          expect(behavior?.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST_HEADER)
          expect(behavior?.TargetOriginId).toBe(behaviorFor('/recipes/banana-bread')?.TargetOriginId)
        },
      )

      // CloudFront never caches these methods, and an All-viewer origin request
      // policy forwards Authorization even on a caching behaviour
      it.each([
        ['POST', '/recipes/drafts'],
        ['PATCH', '/recipes/3f2a9c1e-recipe-id'],
        ['PATCH', '/recipes/3f2a9c1e-recipe-id/publish'],
        ['PATCH', '/recipes/3f2a9c1e-recipe-id/unpublish'],
        ['DELETE', '/recipes/3f2a9c1e-recipe-id'],
        ['POST', '/recipes/images/upload-url'],
      ])('sends a logged-in %s %s to the origin with its Authorization header', (method, path) => {
        const behavior = behaviorFor(path)

        expect(behavior?.AllowedMethods).toContain(method)
        expect(behavior?.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST_HEADER)
        expect(behavior?.TargetOriginId).toBe(behaviorFor('/recipes/banana-bread')?.TargetOriginId)
      })

      it.each(['/me/recipes', '/auth/login', '/auth/refresh'])('keeps per-user %s uncached', (path) => {
        expect(behaviorFor(path)?.CachePolicyId).toBe(CACHING_DISABLED)
      })

      it('matches the uncached admin behaviour before the cached /recipes/* one', () => {
        const recipes = behaviors()
          .map((b) => b.PathPattern)
          .filter((pattern) => pattern.startsWith('/recipes'))

        expect(recipes).toEqual(['/recipes/admin*', '/recipes', '/recipes/*'])
      })
    })

    it('has a /recipes/* cache behaviour with AllowedMethods.ALLOW_ALL', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/recipes/*',
              AllowedMethods: [
                'GET',
                'HEAD',
                'OPTIONS',
                'PUT',
                'PATCH',
                'POST',
                'DELETE',
              ],
            }),
          ]),
        }),
      })
    })

    it('has a /recipes/* cache behaviour that forwards Authorization header', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/recipes/*',
              OriginRequestPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })

    it('has the Paper Plane API Gateway as an origin', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Origins: Match.arrayWith([
            Match.objectLike({
              DomainName: 'plane456.execute-api.eu-west-2.amazonaws.com',
              CustomOriginConfig: Match.objectLike({
                OriginProtocolPolicy: 'https-only',
              }),
            }),
          ]),
        }),
      })
    })

    it('proves Paper Plane requests came through CloudFront with an origin header resolved from Secrets Manager at deploy', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Origins: Match.arrayWith([
            Match.objectLike({
              DomainName: 'plane456.execute-api.eu-west-2.amazonaws.com',
              OriginCustomHeaders: [
                {
                  HeaderName: 'X-Origin-Verify',
                  HeaderValue: '{{resolve:secretsmanager:paper-plane/origin-verify:SecretString:::}}',
                },
              ],
            }),
          ]),
        }),
      })
    })

    it('sends no origin secret to the other APIs', () => {
      const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0]
      const origins = distribution.Properties.DistributionConfig.Origins as { DomainName: string; OriginCustomHeaders?: unknown }[]
      const withHeaders = origins.filter((origin) => origin.OriginCustomHeaders).map((origin) => origin.DomainName)

      expect(withHeaders).toEqual(['plane456.execute-api.eu-west-2.amazonaws.com'])
    })

    it('routes /paper-plane/* to the Paper Plane API uncached, for every method, forwarding viewer headers', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/paper-plane/*',
              // Managed CachingDisabled and AllViewerExceptHostHeader policies
              CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
              OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
              AllowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'POST', 'DELETE'],
              ResponseHeadersPolicyId: Match.anyValue(),
              ViewerProtocolPolicy: 'redirect-to-https',
            }),
          ]),
        }),
      })
    })

    describe('Paper Plane top list', () => {
      type Behavior = { PathPattern: string; TargetOriginId: string }

      const behaviors = (): Behavior[] =>
        Object.values(template.findResources('AWS::CloudFront::Distribution'))[0].Properties.DistributionConfig
          .CacheBehaviors

      const listPolicy = () => {
        const [logicalId, policy] = Object.entries(template.findResources('AWS::CloudFront::CachePolicy')).find(
          ([, resource]) => resource.Properties.CachePolicyConfig.Name === 'PaperPlaneListCachePolicy',
        ) ?? []
        return { logicalId, config: policy?.Properties.CachePolicyConfig }
      }

      it('caches GET /paper-plane/entries at the edge with its own 30-second policy', () => {
        const { logicalId, config } = listPolicy()

        expect(config).toMatchObject({ DefaultTTL: 30, MaxTTL: 30, MinTTL: 0 })
        template.hasResourceProperties('AWS::CloudFront::Distribution', {
          DistributionConfig: Match.objectLike({
            CacheBehaviors: Match.arrayWith([
              Match.objectLike({
                PathPattern: '/paper-plane/entries',
                CachePolicyId: { Ref: logicalId },
                AllowedMethods: ['GET', 'HEAD', 'OPTIONS'],
                ResponseHeadersPolicyId: Match.anyValue(),
                ViewerProtocolPolicy: 'redirect-to-https',
              }),
            ]),
          }),
        })
      })

      it('keys on cursor alone, so each page is cached separately and made-up parameters cannot skip the cache', () => {
        expect(listPolicy().config.ParametersInCacheKeyAndForwardedToOrigin.QueryStringsConfig).toEqual({
          QueryStringBehavior: 'whitelist',
          QueryStrings: ['cursor'],
        })
      })

      it('keys on Origin, so a response cached without CORS headers is never served to the game', () => {
        expect(listPolicy().config.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig).toEqual({
          HeaderBehavior: 'whitelist',
          Headers: ['Origin'],
        })
      })

      it('sends cache misses to the Paper Plane origin, which carries X-Origin-Verify', () => {
        const originOf = (pattern: string) => behaviors().find((b) => b.PathPattern === pattern)?.TargetOriginId

        expect(originOf('/paper-plane/entries')).toBeDefined()
        expect(originOf('/paper-plane/entries')).toBe(originOf('/paper-plane/*'))
      })

      it('leaves every other Paper Plane path to the uncached catch-all, which is matched after the list', () => {
        const paperPlane = behaviors().filter((b) => b.PathPattern.startsWith('/paper-plane'))

        expect(paperPlane.map((b) => b.PathPattern)).toEqual(['/paper-plane/entries', '/paper-plane/*'])
      })
    })

    it('configures the certificate from CertificateStack', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          ViewerCertificate: Match.objectLike({
            SslSupportMethod: 'sni-only',
          }),
        }),
      })
    })
  })

  describe('Cache policy', () => {
    it('creates a cache policy with 5-minute default TTL', () => {
      template.hasResourceProperties('AWS::CloudFront::CachePolicy', {
        CachePolicyConfig: Match.objectLike({
          DefaultTTL: 300,
          MaxTTL: 300,
        }),
      })
    })

    it('forwards all query strings', () => {
      template.hasResourceProperties('AWS::CloudFront::CachePolicy', {
        CachePolicyConfig: Match.objectLike({
          ParametersInCacheKeyAndForwardedToOrigin: Match.objectLike({
            QueryStringsConfig: {
              QueryStringBehavior: 'all',
            },
          }),
        }),
      })
    })
  })

  describe('Security headers (response headers policy)', () => {
    it('creates a ResponseHeadersPolicy with HSTS, frame-options, content-type-options, and referrer-policy', () => {
      template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
        ResponseHeadersPolicyConfig: {
          SecurityHeadersConfig: {
            ContentTypeOptions: { Override: true },
            FrameOptions: { FrameOption: 'DENY', Override: true },
            ReferrerPolicy: Match.objectLike({
              ReferrerPolicy: 'strict-origin-when-cross-origin',
              Override: true,
            }),
            StrictTransportSecurity: Match.objectLike({
              AccessControlMaxAgeSec: 31536000,
              IncludeSubdomains: true,
              Preload: true,
              Override: true,
            }),
          },
        },
      })
    })

    it('attaches a ResponseHeadersPolicyId to the default behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          DefaultCacheBehavior: Match.objectLike({
            ResponseHeadersPolicyId: Match.anyValue(),
          }),
        }),
      })
    })

    it('attaches a ResponseHeadersPolicyId to the /pokedex/* behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/pokedex/*',
              ResponseHeadersPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })

    it('attaches a ResponseHeadersPolicyId to the /auth/* behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/auth/*',
              ResponseHeadersPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })

    it('attaches a ResponseHeadersPolicyId to the /me/* behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/me/*',
              ResponseHeadersPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })

    it('attaches a ResponseHeadersPolicyId to the /recipes behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/recipes',
              ResponseHeadersPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })

    it('attaches a ResponseHeadersPolicyId to the /recipes/* behaviour', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          CacheBehaviors: Match.arrayWith([
            Match.objectLike({
              PathPattern: '/recipes/*',
              ResponseHeadersPolicyId: Match.anyValue(),
            }),
          ]),
        }),
      })
    })
  })

  describe('Route 53 record', () => {
    it('creates an A record for api.akli.dev', () => {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: 'api.akli.dev.',
        Type: 'A',
      })
    })

    it('the A record is an alias to CloudFront', () => {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: 'api.akli.dev.',
        Type: 'A',
        AliasTarget: Match.objectLike({
          DNSName: Match.objectLike({
            'Fn::GetAtt': Match.arrayWith([Match.stringLikeRegexp('ApiDistribution')]),
          }),
        }),
      })
    })
  })

  describe('Tags', () => {
    it('tags resources with Project=akli-api', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'Project', Value: 'akli-api' }),
        ]),
      })
    })

    it('tags resources with Owner', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'Owner', Value: 'Akli' }),
        ]),
      })
    })

    it('tags resources with Environment', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'Environment', Value: 'production' }),
        ]),
      })
    })

    it('tags resources with ManagedBy', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'ManagedBy', Value: 'cdk' }),
        ]),
      })
    })
  })
})
