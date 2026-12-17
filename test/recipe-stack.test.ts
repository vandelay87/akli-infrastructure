import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { RecipeStack } from '../lib/recipe-stack'
import { expectRetained } from './cdk-test-helpers'

function createTestStack(): Template {
  const app = new cdk.App()

  cdk.Tags.of(app).add('Owner', 'Akli')
  cdk.Tags.of(app).add('CostCenter', 'Recipes')

  const stack = new RecipeStack(app, 'TestRecipeStack', {
    env: { account: '123456789012', region: 'eu-west-2' },
    userPoolId: 'eu-west-2_TestPool123',
    userPoolClientId: 'test-client-id-abc',
    userPoolArn: 'arn:aws:cognito-idp:eu-west-2:123456789012:userpool/eu-west-2_TestPool123',
    tags: {
      Project: 'recipes',
      Environment: 'production',
      ManagedBy: 'cdk',
    },
  })

  return Template.fromStack(stack)
}

describe('RecipeStack', () => {
  let template: Template

  beforeAll(() => {
    template = createTestStack()
  })

  describe('DynamoDB table', () => {
    it('creates a DynamoDB table named recipes', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'recipes',
      })
    })

    it('has partition key id of type String', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        KeySchema: [
          { AttributeName: 'id', KeyType: 'HASH' },
        ],
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'id', AttributeType: 'S' },
        ]),
      })
    })

    it('uses on-demand billing (PAY_PER_REQUEST)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        BillingMode: 'PAY_PER_REQUEST',
      })
    })

    it('enables Point-in-Time Recovery', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        PointInTimeRecoverySpecification: {
          PointInTimeRecoveryEnabled: true,
        },
      })
    })
  })

  describe('DynamoDB TTL', () => {
    it('enables native TTL on the recipes table using the ttl attribute', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', Match.objectLike({
        TableName: 'recipes',
        TimeToLiveSpecification: {
          AttributeName: 'ttl',
          Enabled: true,
        },
      }))
    })

    it('does not include ttl in the recipes table AttributeDefinitions (TTL is metadata, not a key)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', Match.objectLike({
        TableName: 'recipes',
        AttributeDefinitions: Match.not(Match.arrayWith([
          Match.objectLike({ AttributeName: 'ttl' }),
        ])),
      }))
    })
  })

  describe('GSI status-createdAt-index', () => {
    it('creates GSI with name status-createdAt-index', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'status-createdAt-index',
          }),
        ]),
      })
    })

    it('has partition key status (String)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'status-createdAt-index',
            KeySchema: Match.arrayWith([
              { AttributeName: 'status', KeyType: 'HASH' },
            ]),
          }),
        ]),
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'status', AttributeType: 'S' },
        ]),
      })
    })

    it('has sort key createdAt (String)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'status-createdAt-index',
            KeySchema: Match.arrayWith([
              { AttributeName: 'createdAt', KeyType: 'RANGE' },
            ]),
          }),
        ]),
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'createdAt', AttributeType: 'S' },
        ]),
      })
    })
  })

  describe('GSI authorId-createdAt-index', () => {
    it('creates GSI with name authorId-createdAt-index', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'authorId-createdAt-index',
          }),
        ]),
      })
    })

    it('has partition key authorId (String)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'authorId-createdAt-index',
            KeySchema: Match.arrayWith([
              { AttributeName: 'authorId', KeyType: 'HASH' },
            ]),
          }),
        ]),
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'authorId', AttributeType: 'S' },
        ]),
      })
    })

    it('has sort key createdAt (String)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'authorId-createdAt-index',
            KeySchema: Match.arrayWith([
              { AttributeName: 'createdAt', KeyType: 'RANGE' },
            ]),
          }),
        ]),
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'createdAt', AttributeType: 'S' },
        ]),
      })
    })
  })

  describe('GSI slug-index', () => {
    it('creates GSI with name slug-index', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'slug-index',
          }),
        ]),
      })
    })

    it('has partition key slug (String)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'slug-index',
            KeySchema: [
              { AttributeName: 'slug', KeyType: 'HASH' },
            ],
          }),
        ]),
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'slug', AttributeType: 'S' },
        ]),
      })
    })

    it('uses KEYS_ONLY projection', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'slug-index',
            Projection: { ProjectionType: 'KEYS_ONLY' },
          }),
        ]),
      })
    })
  })

  describe('S3 image bucket', () => {
    it('creates an S3 bucket named akli-recipe-images-{account-id}-eu-west-2', () => {
      template.hasResourceProperties('AWS::S3::Bucket', {
        BucketName: 'akli-recipe-images-123456789012-eu-west-2',
      })
    })

    it('blocks all public access', () => {
      template.hasResourceProperties('AWS::S3::Bucket', {
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
      })
    })

    it('has a lifecycle rule to abort incomplete multipart uploads after 1 day', () => {
      template.hasResourceProperties('AWS::S3::Bucket', {
        LifecycleConfiguration: {
          Rules: Match.arrayWith([
            Match.objectLike({
              AbortIncompleteMultipartUpload: {
                DaysAfterInitiation: 1,
              },
              Status: 'Enabled',
            }),
          ]),
        },
      })
    })

    it('allows PUT from https://akli.dev via CORS', () => {
      template.hasResourceProperties('AWS::S3::Bucket', {
        CorsConfiguration: {
          CorsRules: Match.arrayWith([
            Match.objectLike({
              AllowedMethods: Match.arrayWith(['PUT']),
              AllowedOrigins: Match.arrayWith(['https://akli.dev']),
            }),
          ]),
        },
      })
    })
  })

  describe('HTTP API Gateway', () => {
    it('creates an HTTP API (ApiGatewayV2)', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        ProtocolType: 'HTTP',
      })
    })

    it('throttles the default stage, capping direct execute-api calls as well as CloudFront ones', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
        StageName: '$default',
        DefaultRouteSettings: Match.objectLike({
          ThrottlingRateLimit: 20,
          ThrottlingBurstLimit: 40,
        }),
      })
    })
  })

  describe('CORS', () => {
    it('configures CORS to allow https://akli.dev', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        CorsConfiguration: Match.objectLike({
          AllowOrigins: Match.arrayWith(['https://akli.dev']),
        }),
      })
    })

    it('allows GET, POST, PUT, PATCH, and DELETE methods', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        CorsConfiguration: Match.objectLike({
          AllowMethods: Match.arrayWith(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        }),
      })
    })

    it('allows Content-Type and Authorization headers', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        CorsConfiguration: Match.objectLike({
          AllowHeaders: Match.arrayWith(['Content-Type', 'Authorization']),
        }),
      })
    })
  })

  describe('Routes', () => {
    it('has a GET /recipes route (public)', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'GET /recipes',
        AuthorizationType: 'NONE',
      })
    })

    it('has a GET /recipes/{slug} route (public)', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'GET /recipes/{slug}',
        AuthorizationType: 'NONE',
      })
    })

    it('has a GET /recipes/tags route (public)', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'GET /recipes/tags',
        AuthorizationType: 'NONE',
      })
    })

    it('has a GET /me/recipes route (protected)', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'GET /me/recipes',
        AuthorizationType: 'JWT',
      })
    })

    it('does not expose the old PUT /recipes/{id} route', () => {
      template.resourcePropertiesCountIs('AWS::ApiGatewayV2::Route', {
        RouteKey: 'PUT /recipes/{id}',
      }, 0)
    })

    it('has a POST /recipes/images/upload-url route (protected)', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /recipes/images/upload-url',
        AuthorizationType: 'JWT',
      })
    })

    const adminRoutes = [
      'POST /recipes/drafts',
      'GET /recipes/admin',
      'PATCH /recipes/{id}',
      'PATCH /recipes/{id}/publish',
      'PATCH /recipes/{id}/unpublish',
      'DELETE /recipes/{id}',
    ]

    it.each(adminRoutes)('route %s has AuthorizationType: JWT', (routeKey) => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', Match.objectLike({
        RouteKey: routeKey,
        AuthorizationType: 'JWT',
        AuthorizerId: Match.anyValue(),
      }))
    })

    it('does not expose the old POST /recipes route', () => {
      template.resourcePropertiesCountIs('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /recipes',
      }, 0)
    })

    describe('GET /recipes/admin/{id} — admin single recipe', () => {
      it('has a GET /recipes/admin/{id} route with AuthorizationType: JWT', () => {
        template.hasResourceProperties('AWS::ApiGatewayV2::Route', Match.objectLike({
          RouteKey: 'GET /recipes/admin/{id}',
          AuthorizationType: 'JWT',
          AuthorizerId: Match.anyValue(),
        }))
      })

      it('points the GET /recipes/admin/{id} route at the recipe handler integration', () => {
        const routes = template.findResources('AWS::ApiGatewayV2::Route', {
          Properties: Match.objectLike({ RouteKey: 'GET /recipes/admin/{id}' }),
        })
        const routeEntries = Object.values(routes)
        expect(routeEntries).toHaveLength(1)
        const target = (routeEntries[0] as { Properties: { Target: unknown } }).Properties.Target
        const serialised = JSON.stringify(target)
        expect(serialised).toMatch(/RecipeHandlerIntegration/)
        expect(serialised).not.toMatch(/RecipeImageHandlerIntegration/)
      })

      it('does not add a new AWS::Lambda::Permission resource for the new route', () => {
        // Existing permissions: RecipeImagesBucket→ImageResizer,
        // RecipeHandler→ApiGateway, RecipeImageHandler→ApiGateway.
        // The recipe handler's wildcard /*/* sourceArn covers every route.
        const permissions = template.findResources('AWS::Lambda::Permission')
        expect(Object.keys(permissions)).toHaveLength(3)
      })

      it('the existing RecipeHandler ApiGateway permission uses a wildcard sourceArn ending in /*/*', () => {
        template.hasResourceProperties('AWS::Lambda::Permission', Match.objectLike({
          Action: 'lambda:InvokeFunction',
          Principal: 'apigateway.amazonaws.com',
          FunctionName: Match.objectLike({
            'Fn::GetAtt': Match.arrayWith([Match.stringLikeRegexp('^RecipeHandler.*')]),
          }),
          SourceArn: {
            'Fn::Join': [
              '',
              Match.arrayWith(['/*/*']),
            ],
          },
        }))
      })
    })
  })

  describe('IAM — recipe handler role', () => {
    it('grants s3:DeleteObject on the image bucket ARN', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: Match.arrayWith([
          { Ref: Match.stringLikeRegexp('^RecipeHandlerServiceRole.*') },
        ]),
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 's3:DeleteObject*',
              Effect: 'Allow',
              Resource: {
                'Fn::Join': [
                  '',
                  [
                    { 'Fn::GetAtt': [Match.stringLikeRegexp('^RecipeImagesBucket.*'), 'Arn'] },
                    '/*',
                  ],
                ],
              },
            }),
          ]),
        }),
      })
    })
  })

  describe('IAM — image-resizer role', () => {
    it('image-resizer Lambda environment includes TABLE_NAME set to the recipes table name', () => {
      template.hasResourceProperties('AWS::Lambda::Function', Match.objectLike({
        FunctionName: 'akli-image-resizer',
        Environment: {
          Variables: Match.objectLike({
            TABLE_NAME: { Ref: Match.stringLikeRegexp('^RecipesTable.*') },
          }),
        },
      }))
    })

    it('grants dynamodb:UpdateItem on the recipes table ARN', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: Match.arrayWith([
          { Ref: Match.stringLikeRegexp('^ImageResizerServiceRole.*') },
        ]),
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'dynamodb:UpdateItem',
              Effect: 'Allow',
              Resource: { 'Fn::GetAtt': [Match.stringLikeRegexp('^RecipesTable.*'), 'Arn'] },
            }),
          ]),
        }),
      })
    })

    it('grants dynamodb:Query on the slug-index GSI ARN', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: Match.arrayWith([
          { Ref: Match.stringLikeRegexp('^ImageResizerServiceRole.*') },
        ]),
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'dynamodb:Query',
              Effect: 'Allow',
              Resource: Match.objectLike({
                'Fn::Join': Match.arrayWith([
                  Match.arrayWith([Match.stringLikeRegexp('/index/slug-index$')]),
                ]),
              }),
            }),
          ]),
        }),
      })
    })

    it('does not grant dynamodb:PutItem, dynamodb:DeleteItem, or dynamodb:Scan on the image-resizer role', () => {
      const assertResizerLacks = (action: string) => {
        // CDK consolidates actions into either a string or string[] — assert both forms.
        for (const actionMatcher of [action, Match.arrayWith([action])]) {
          template.hasResourceProperties('AWS::IAM::Policy', {
            Roles: Match.arrayWith([
              { Ref: Match.stringLikeRegexp('^ImageResizerServiceRole.*') },
            ]),
            PolicyDocument: Match.objectLike({
              Statement: Match.not(Match.arrayWith([
                Match.objectLike({ Action: actionMatcher }),
              ])),
            }),
          })
        }
      }

      for (const action of ['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:Scan']) {
        assertResizerLacks(action)
      }
    })
  })

  describe('IAM — recipe-image-handler role', () => {
    it('recipe-image-handler Lambda environment includes TABLE_NAME set to the recipes table name', () => {
      template.hasResourceProperties('AWS::Lambda::Function', Match.objectLike({
        FunctionName: 'akli-recipe-image-handler',
        Environment: {
          Variables: Match.objectLike({
            TABLE_NAME: { Ref: Match.stringLikeRegexp('^RecipesTable.*') },
          }),
        },
      }))
    })

    it('grants dynamodb:GetItem on the recipes table ARN (table-level, not GSI)', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: Match.arrayWith([
          { Ref: Match.stringLikeRegexp('^RecipeImageHandlerServiceRole.*') },
        ]),
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'dynamodb:GetItem',
              Effect: 'Allow',
              Resource: { 'Fn::GetAtt': [Match.stringLikeRegexp('^RecipesTable.*'), 'Arn'] },
            }),
          ]),
        }),
      })
    })
  })

  describe('JWT Authoriser', () => {
    it('creates a JWT authoriser', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
        AuthorizerType: 'JWT',
        IdentitySource: Match.arrayWith(['$request.header.Authorization']),
      })
    })

    it('configures the JWT authoriser with Issuer and Audience', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
        JwtConfiguration: Match.objectLike({
          Issuer: Match.anyValue(),
          Audience: Match.anyValue(),
        }),
      })
    })
  })

  describe('Tags', () => {
    it('tags the table with Owner', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'Owner', Value: 'Akli' }),
        ]),
      })
    })

    it('tags the table with CostCenter', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'CostCenter', Value: 'Recipes' }),
        ]),
      })
    })

    it('tags the table with Project=recipes', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'Project', Value: 'recipes' }),
        ]),
      })
    })

    it('tags the table with Environment=production', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'Environment', Value: 'production' }),
        ]),
      })
    })

    it('tags the table with ManagedBy=cdk', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith([
          Match.objectLike({ Key: 'ManagedBy', Value: 'cdk' }),
        ]),
      })
    })
  })

  // Spec 0001: Terraform adopts these before the cutover deletes this stack.
  describe('Retained when the stack is deleted', () => {
    it.each([
      ['the recipes table', 'AWS::DynamoDB::Table'],
      ['the recipe-images bucket', 'AWS::S3::Bucket'],
      ['its bucket policy', 'AWS::S3::BucketPolicy'],
      // Deleting this custom resource clears the bucket's notifications,
      // which by then are Terraform's.
      ['its event notifications', 'Custom::S3BucketNotifications'],
    ])('retains %s', (_name, type) => {
      expectRetained(template, type)
    })
  })
})
