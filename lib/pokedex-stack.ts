import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import type { StackProps } from 'aws-cdk-lib';
import { CfnOutput, CustomResource, Duration, Stack } from 'aws-cdk-lib'
import { CorsHttpMethod, HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2'
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import { Provider } from 'aws-cdk-lib/custom-resources'
import type { Construct } from 'constructs'
import { applyStackTags, DEFAULT_API_THROTTLE, throttleDefaultStage } from './utils'

export class PokedexStack extends Stack {
  public readonly httpApi: HttpApi

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props)

    const table = new dynamodb.Table(this, 'PokemonTable', {
      tableName: 'pokedex-pokemon',
      partitionKey: { name: 'id', type: dynamodb.AttributeType.NUMBER },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    })

    // Seed DynamoDB from data/pokemon.json via Custom Resource
    const pokemonDataPath = path.join(__dirname, '..', 'data', 'pokemon.json')
    const pokemonDataHash = crypto
      .createHash('md5')
      .update(fs.readFileSync(pokemonDataPath, 'utf-8'))
      .digest('hex')

    const seederFunction = new NodejsFunction(this, 'SeedPokemonHandler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      memorySize: 256,
      timeout: Duration.minutes(5),
      entry: path.join(__dirname, '..', 'functions', 'pokedex', 'seed-pokemon.ts'),
      handler: 'onEvent',
      environment: {
        TABLE_NAME: table.tableName,
      },
      bundling: {
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (inputDir: string, outputDir: string) => [
            `cp ${inputDir}/data/pokemon.json ${outputDir}/pokemon.json`,
          ],
        },
      },
    })

    table.grant(seederFunction, 'dynamodb:BatchWriteItem')

    const seedProvider = new Provider(this, 'SeedPokemonProvider', {
      onEventHandler: seederFunction,
    })

    new CustomResource(this, 'SeedPokemonResource', {
      serviceToken: seedProvider.serviceToken,
      properties: {
        DataHash: pokemonDataHash,
      },
    })

    const pokemonFunction = new NodejsFunction(this, 'PokemonHandler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      memorySize: 256,
      timeout: Duration.seconds(10),
      entry: path.join(__dirname, '..', 'functions', 'pokedex', 'pokedex-handler.ts'),
      handler: 'handler',
      environment: {
        TABLE_NAME: table.tableName,
      },
    })

    table.grantReadData(pokemonFunction)

    // HTTP API Gateway (v2) for the Pokedex API
    const pokemonIntegration = new HttpLambdaIntegration('PokemonIntegration', pokemonFunction)

    this.httpApi = new HttpApi(this, 'PokedexHttpApi', {
      apiName: 'pokedex-api',
      description: 'HTTP API Gateway for the Pokedex API',
      corsPreflight: {
        allowOrigins: ['https://akli.dev', 'https://pokedex.akli.dev'],
        allowMethods: [CorsHttpMethod.GET],
        allowHeaders: ['Content-Type'],
      },
    })

    throttleDefaultStage(this.httpApi, DEFAULT_API_THROTTLE)

    this.httpApi.addRoutes({
      path: '/pokedex/pokemon',
      methods: [HttpMethod.GET],
      integration: pokemonIntegration,
    })

    this.httpApi.addRoutes({
      path: '/pokedex/pokemon/{id}',
      methods: [HttpMethod.GET],
      integration: pokemonIntegration,
    })

    new CfnOutput(this, 'PokedexApiUrl', {
      value: this.httpApi.apiEndpoint,
      description: 'Pokedex HTTP API Gateway endpoint URL',
    })

    applyStackTags(this, props)
  }
}
