import * as fs from 'fs'
import * as path from 'path'
import type { StackProps } from 'aws-cdk-lib'
import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib'
import { CorsHttpMethod, HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2'
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import { Trigger } from 'aws-cdk-lib/triggers'
import type { Construct } from 'constructs'
import { applyStackTags } from './utils'

/**
 * Backend for the Paper Plane leaderboard (plane.akli.dev): one entry per
 * player, scored by re-running the flight simulation from
 * `@akli-dev/paper-plane` on the server. `ApiStack` serves it under
 * api.akli.dev/paper-plane/*.
 */
export class PaperPlaneStack extends Stack {
  public readonly httpApi: HttpApi

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props)

    const table = new dynamodb.Table(this, 'EntriesTable', {
      tableName: 'paper-plane-entries',
      partitionKey: { name: 'playerId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    })

    // Every entry shares one `board` value, so this index holds the whole
    // board sorted by distance: top-N, paging and rank counts. It carries
    // only public fields, never the stored design or throw.
    table.addGlobalSecondaryIndex({
      indexName: 'by-distance',
      partitionKey: { name: 'board', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'distance', type: dynamodb.AttributeType.NUMBER },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: ['displayName', 'silhouette'],
    })

    // The player ID authorises submit and rename, so read endpoints name
    // entries by a random public entry ID instead. This index maps it back
    // to the player ID for replays and list cursors.
    table.addGlobalSecondaryIndex({
      indexName: 'by-entry',
      partitionKey: { name: 'entryId', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    })

    // Per-player and per-IP write counters, one item per key and window.
    // They are worthless once their window is over, so TTL clears them and
    // nothing is kept if the stack goes.
    const rateLimitTable = new dynamodb.Table(this, 'RateLimitTable', {
      tableName: 'paper-plane-rate-limits',
      partitionKey: { name: 'key', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      removalPolicy: RemovalPolicy.DESTROY,
    })

    const leaderboardFunction = new NodejsFunction(this, 'LeaderboardHandler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      memorySize: 256,
      timeout: Duration.seconds(10),
      entry: path.join(__dirname, '..', 'lambda', 'paper-plane-handler.ts'),
      handler: 'handler',
      environment: {
        TABLE_NAME: table.tableName,
        RATE_LIMIT_TABLE_NAME: rateLimitTable.tableName,
      },
    })

    table.grantReadWriteData(leaderboardFunction)
    rateLimitTable.grant(leaderboardFunction, 'dynamodb:UpdateItem')

    // Rescoring: when the pinned core version changes, every stored entry
    // is re-flown under the new physics during `cdk deploy`. The pin rides
    // in the environment, so a new pin is a new function version, and the
    // Trigger runs on every new version. It runs after the new leaderboard
    // handler is live, so nothing scored under the old physics lands after it.
    const packageJsonPath = path.join(__dirname, '..', 'package.json')
    const pinnedCore: string = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8')).dependencies['@akli-dev/paper-plane']

    const rescoreFunction = new NodejsFunction(this, 'RescoreHandler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      memorySize: 512,
      timeout: Duration.minutes(15),
      entry: path.join(__dirname, '..', 'lambda', 'paper-plane-rescore.ts'),
      handler: 'handler',
      environment: {
        TABLE_NAME: table.tableName,
        PAPER_PLANE_CORE_VERSION: pinnedCore,
      },
    })

    table.grant(rescoreFunction, 'dynamodb:Scan', 'dynamodb:GetItem', 'dynamodb:UpdateItem')

    new Trigger(this, 'RescoreTrigger', {
      handler: rescoreFunction,
      timeout: Duration.minutes(15),
      executeAfter: [table, leaderboardFunction],
    })

    const integration = new HttpLambdaIntegration('LeaderboardIntegration', leaderboardFunction)

    this.httpApi = new HttpApi(this, 'PaperPlaneHttpApi', {
      apiName: 'paper-plane-api',
      description: 'HTTP API Gateway for the Paper Plane leaderboard',
      corsPreflight: {
        allowOrigins: ['https://plane.akli.dev'],
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST, CorsHttpMethod.PUT],
        allowHeaders: ['Content-Type'],
      },
    })

    this.httpApi.addRoutes({
      path: '/paper-plane/submissions',
      methods: [HttpMethod.POST],
      integration,
    })

    this.httpApi.addRoutes({
      path: '/paper-plane/players/{playerId}',
      methods: [HttpMethod.GET],
      integration,
    })

    this.httpApi.addRoutes({
      path: '/paper-plane/entries',
      methods: [HttpMethod.GET],
      integration,
    })

    this.httpApi.addRoutes({
      path: '/paper-plane/entries/{entryId}/replay',
      methods: [HttpMethod.GET],
      integration,
    })

    this.httpApi.addRoutes({
      path: '/paper-plane/players/{playerId}/name',
      methods: [HttpMethod.PUT],
      integration,
    })

    new CfnOutput(this, 'PaperPlaneApiUrl', {
      value: this.httpApi.apiEndpoint,
      description: 'Paper Plane HTTP API Gateway endpoint URL',
    })

    applyStackTags(this, props)
  }
}
