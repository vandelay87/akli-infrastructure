import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { PaperPlaneStack } from '../lib/paper-plane-stack'
import packageJson from '../package.json'
import { expectRetained } from './cdk-test-helpers'

function createTestStack(): Template {
  const app = new cdk.App()

  cdk.Tags.of(app).add('Owner', 'Akli')
  cdk.Tags.of(app).add('CostCenter', 'PaperPlane')

  const stack = new PaperPlaneStack(app, 'TestPaperPlaneStack', {
    env: { account: '123456789012', region: 'eu-west-2' },
    tags: {
      Project: 'paper-plane',
      Environment: 'production',
      ManagedBy: 'cdk',
    },
  })

  return Template.fromStack(stack)
}

describe('PaperPlaneStack', () => {
  let template: Template

  beforeAll(() => {
    template = createTestStack()
  })

  describe('DynamoDB table', () => {
    it('creates a table named paper-plane-entries keyed by player ID alone', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'paper-plane-entries',
        KeySchema: Match.exact([{ AttributeName: 'playerId', KeyType: 'HASH' }]),
        BillingMode: 'PAY_PER_REQUEST',
      })
    })

    it('orders the board by distance through a by-distance index', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'board', AttributeType: 'S' },
          { AttributeName: 'distance', AttributeType: 'N' },
        ]),
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'by-distance',
            KeySchema: [
              { AttributeName: 'board', KeyType: 'HASH' },
              { AttributeName: 'distance', KeyType: 'RANGE' },
            ],
          }),
        ]),
      })
    })

    it('finds an entry by its public entry ID through a keys-only by-entry index', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        AttributeDefinitions: Match.arrayWith([{ AttributeName: 'entryId', AttributeType: 'S' }]),
        GlobalSecondaryIndexes: Match.arrayWith([
          {
            IndexName: 'by-entry',
            KeySchema: [{ AttributeName: 'entryId', KeyType: 'HASH' }],
            Projection: { ProjectionType: 'KEYS_ONLY' },
          },
        ]),
      })
    })

    it('keeps the table, and its point-in-time backups, if the stack goes', () => {
      template.hasResource('AWS::DynamoDB::Table', {
        DeletionPolicy: 'Retain',
        Properties: Match.objectLike({
          PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        }),
      })
    })
  })

  describe('Rate-limit table', () => {
    it('counts writes per key and window in a table that expires old windows', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'paper-plane-rate-limits',
        KeySchema: Match.exact([{ AttributeName: 'key', KeyType: 'HASH' }]),
        BillingMode: 'PAY_PER_REQUEST',
        TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
      })
    })

    it('lets the handler only update counters there', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'dynamodb:UpdateItem',
              Effect: 'Allow',
              Resource: Match.arrayWith([{ 'Fn::GetAtt': [Match.stringLikeRegexp('RateLimitTable'), 'Arn'] }]),
            }),
          ]),
        },
      })
    })
  })

  describe('Lambda function', () => {
    it('runs the handler on Node.js 22 with 256 MB and a 10 second timeout', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        Runtime: 'nodejs22.x',
        MemorySize: 256,
        Timeout: 10,
        Environment: { Variables: { TABLE_NAME: Match.anyValue(), RATE_LIMIT_TABLE_NAME: Match.anyValue() } },
      })
    })

    it('grants read and write on the table only, not a wildcard', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith(['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:UpdateItem']),
              Effect: 'Allow',
              Resource: Match.not('*'),
            }),
          ]),
        },
      })
    })
  })

  describe('Origin secret', () => {
    const secretId = () => Object.keys(template.findResources('AWS::SecretsManager::Secret'))[0]

    it('generates the secret CloudFront sends as an origin header, so it is never in the repo or template', () => {
      template.hasResourceProperties('AWS::SecretsManager::Secret', {
        Name: 'paper-plane/origin-verify',
        GenerateSecretString: Match.objectLike({ ExcludePunctuation: true }),
        SecretString: Match.absent(),
      })
    })

    it('tells the leaderboard handler which secret to check requests against', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        MemorySize: 256,
        Environment: { Variables: Match.objectLike({ ORIGIN_SECRET_ARN: { Ref: secretId() } }) },
      })
    })

    it('lets the leaderboard handler read that secret', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith(['secretsmanager:GetSecretValue']),
              Effect: 'Allow',
              Resource: { Ref: secretId() },
            }),
          ]),
        },
      })
    })
  })

  describe('Rescoring', () => {
    const pinnedCore = packageJson.dependencies['@akli-dev/paper-plane']

    function rescoreFunctionId(): string {
      const [id] = Object.keys(template.findResources('AWS::Lambda::Function', {
        Properties: { Environment: { Variables: { PAPER_PLANE_CORE_VERSION: Match.anyValue() } } },
      }))
      return id
    }

    it('pins core to an exact version', () => {
      expect(pinnedCore).toMatch(/^\d+\.\d+\.\d+$/)
    })

    it('carries the pinned core version on the rescore function, so a new pin is a new function version', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        Runtime: 'nodejs22.x',
        Timeout: 900,
        Environment: { Variables: { TABLE_NAME: Match.anyValue(), PAPER_PLANE_CORE_VERSION: pinnedCore } },
      })
    })

    it('runs the rescore function on deploy whenever its version changes, waiting up to 15 minutes', () => {
      const [versionId] = Object.keys(template.findResources('AWS::Lambda::Version', {
        Properties: { FunctionName: { Ref: rescoreFunctionId() } },
      }))
      template.hasResourceProperties('Custom::Trigger', {
        HandlerArn: { Ref: versionId },
        InvocationType: 'RequestResponse',
        ExecuteOnHandlerChange: true,
        Timeout: String(15 * 60 * 1000),
      })
    })

    it('rescores only after the table and the new leaderboard handler are deployed', () => {
      const [trigger] = Object.values(template.findResources('Custom::Trigger'))
      const [handlerId] = Object.keys(template.findResources('AWS::Lambda::Function', {
        Properties: { Environment: { Variables: { RATE_LIMIT_TABLE_NAME: Match.anyValue() } } },
      }))
      const [tableId] = Object.keys(template.findResources('AWS::DynamoDB::Table', {
        Properties: { TableName: 'paper-plane-entries' },
      }))
      expect(trigger.DependsOn).toEqual(expect.arrayContaining([handlerId, tableId]))
    })

    it('lets the rescore function scan, read and update the entries table', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: [{ Ref: Match.stringLikeRegexp('^RescoreHandler') }],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith(['dynamodb:Scan', 'dynamodb:GetItem', 'dynamodb:UpdateItem']),
              Effect: 'Allow',
              Resource: Match.not('*'),
            }),
          ]),
        },
      })
    })
  })

  describe('HTTP API Gateway', () => {
    it('creates an HTTP API allowing plane.akli.dev to GET, POST and PUT', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        ProtocolType: 'HTTP',
        CorsConfiguration: Match.objectLike({
          AllowOrigins: ['https://plane.akli.dev'],
          AllowMethods: Match.arrayWith(['GET', 'POST', 'PUT']),
          AllowHeaders: ['Content-Type'],
        }),
      })
    })

    it.each([
      'POST /paper-plane/submissions',
      'PUT /paper-plane/players/{playerId}/name',
      'GET /paper-plane/players/{playerId}',
      'GET /paper-plane/entries',
      'GET /paper-plane/entries/{entryId}/replay',
    ])('has a %s route', (routeKey) => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: routeKey })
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

    it('exports the API URL as a CloudFormation output', () => {
      template.hasOutput('PaperPlaneApiUrl', {})
    })
  })

  describe('Tags', () => {
    it.each([
      ['Owner', 'Akli'],
      ['CostCenter', 'PaperPlane'],
      ['Project', 'paper-plane'],
      ['Environment', 'production'],
      ['ManagedBy', 'cdk'],
    ])('tags the table with %s=%s', (Key, Value) => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith([Match.objectLike({ Key, Value })]),
      })
    })
  })

  // Spec 0001: Terraform adopts these before the cutover deletes this stack.
  describe('Retained when the stack is deleted', () => {
    it('retains the entries and rate-limit tables', () => {
      template.resourceCountIs('AWS::DynamoDB::Table', 2)
      expectRetained(template, 'AWS::DynamoDB::Table')
    })

    it('retains the origin secret', () => {
      expectRetained(template, 'AWS::SecretsManager::Secret', 'OriginSecret')
    })
  })
})
