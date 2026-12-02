#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import { AkliInfrastructureStack } from '../lib/akli-infrastructure-stack';
import { ApiStack } from '../lib/api-stack';
import { AppSiteStack } from '../lib/app-site-stack';
import { AuthStack } from '../lib/auth-stack';
import { CertificateStack } from '../lib/certificate-stack';
import { ImagesStack } from '../lib/images-stack';
import { PaperPlaneStack } from '../lib/paper-plane-stack';
import { PokedexStack } from '../lib/pokedex-stack';
import { RecipeStack } from '../lib/recipe-stack';

const app = new cdk.App();

// Get environment from context or environment variables
const account = app.node.tryGetContext('account') || process.env.CDK_DEFAULT_ACCOUNT;
const region = app.node.tryGetContext('region') || process.env.CDK_DEFAULT_REGION;

// ACM certificate must be in us-east-1 for CloudFront.
// crossRegionReferences allows the main stack (eu-west-2) to consume outputs
// from this stack (us-east-1) via SSM Parameter Store.
const certStack = new CertificateStack(app, 'AkliCertificateStack', {
  env: { account, region: 'us-east-1' },
  crossRegionReferences: true,
  description: 'ACM certificate and Route 53 hosted zone for akli.dev (must be us-east-1)',
})

const akliInfrastructureStack = new AkliInfrastructureStack(app, 'AkliInfrastructureStack', {
  env: { account, region },
  crossRegionReferences: true,
  certificate: certStack.certificate,
  hostedZone: certStack.hostedZone,
  description: 'Static website hosting for akli.dev with CloudFront and S3',

  tags: {
    Project: 'akli-website',
    Environment: 'production',
    ManagedBy: 'CDK',
  },

  terminationProtection: true,
});

const pokedexStack = new PokedexStack(app, 'PokedexStack', {
  env: { account, region: 'eu-west-2' },
  description: 'Pokedex API backend resources (DynamoDB)',

  tags: {
    Project: 'pokedex',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
});

const paperPlaneStack = new PaperPlaneStack(app, 'PaperPlaneStack', {
  env: { account, region: 'eu-west-2' },
  description: 'Paper Plane leaderboard backend (DynamoDB, Lambda, API Gateway)',
  terminationProtection: true,
  tags: {
    Project: 'paper-plane',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
});

const authStack = new AuthStack(app, 'AuthStack', {
  env: { account, region: 'eu-west-2' },
  description: 'Authentication and user management infrastructure',
  terminationProtection: true,
  tags: {
    Project: 'auth',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

const recipeStack = new RecipeStack(app, 'RecipeStack', {
  env: { account, region: 'eu-west-2' },
  description: 'Recipe API backend resources (DynamoDB, S3, Lambda, API Gateway)',
  terminationProtection: true,
  userPoolId: authStack.userPoolId,
  userPoolClientId: authStack.userPoolClientId,
  userPoolArn: authStack.userPoolArn,
  tags: {
    Project: 'recipes',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

new ImagesStack(app, 'ImagesStack', {
  env: { account, region: 'eu-west-2' },
  crossRegionReferences: true,
  hostedZone: certStack.hostedZone,
  imagesCertificate: certStack.imagesCertificate,
  recipeImageBucket: recipeStack.imageBucket,
  siteBucket: akliInfrastructureStack.siteBucket,
  description: 'CloudFront distribution for images.akli.dev (recipe and blog images origins)',
  tags: {
    Project: 'akli-images',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

new AppSiteStack(app, 'PokedexSiteStack', {
  env: { account, region: 'eu-west-2' },
  crossRegionReferences: true,
  appName: 'Pokedex',
  recordName: 'pokedex',
  hostedZone: certStack.hostedZone,
  certificate: certStack.pokedexCertificate,
  bucket: akliInfrastructureStack.pokedexBucket,
  deployRole: akliInfrastructureStack.pokedexDeployRole,
  description: 'CloudFront distribution for pokedex.akli.dev',
  tags: {
    Project: 'akli-pokedex',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

new AppSiteStack(app, 'SandboxSiteStack', {
  env: { account, region: 'eu-west-2' },
  crossRegionReferences: true,
  appName: 'Sandbox',
  recordName: 'sandbox',
  hostedZone: certStack.hostedZone,
  certificate: certStack.sandboxCertificate,
  bucket: akliInfrastructureStack.sandboxBucket,
  deployRole: akliInfrastructureStack.sandboxDeployRole,
  description: 'CloudFront distribution for sandbox.akli.dev',
  tags: {
    Project: 'akli-sandbox',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

new AppSiteStack(app, 'StorybookSiteStack', {
  env: { account, region: 'eu-west-2' },
  crossRegionReferences: true,
  appName: 'Storybook',
  recordName: 'storybook',
  hostedZone: certStack.hostedZone,
  certificate: certStack.storybookCertificate,
  bucket: akliInfrastructureStack.storybookBucket,
  deployRole: akliInfrastructureStack.storybookDeployRole,
  // Storybook's manager UI frames its own iframe.html — DENY would block
  // that same-origin framing. See #255.
  frameOption: cloudfront.HeadersFrameOption.SAMEORIGIN,
  description: 'CloudFront distribution for storybook.akli.dev',
  tags: {
    Project: 'akli-storybook',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

new AppSiteStack(app, 'PaperPlaneSiteStack', {
  env: { account, region: 'eu-west-2' },
  crossRegionReferences: true,
  appName: 'PaperPlane',
  recordName: 'plane',
  hostedZone: certStack.hostedZone,
  certificate: certStack.paperPlaneCertificate,
  bucket: akliInfrastructureStack.paperPlaneBucket,
  deployRole: akliInfrastructureStack.paperPlaneDeployRole,
  description: 'CloudFront distribution for plane.akli.dev',
  tags: {
    Project: 'akli-paper-plane',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
})

new ApiStack(app, 'ApiStack', {
  env: { account, region: 'eu-west-2' },
  crossRegionReferences: true,
  apiCertificate: certStack.apiCertificate,
  hostedZone: certStack.hostedZone,
  pokedexApiUrl: pokedexStack.httpApi.apiEndpoint,
  authApiUrl: authStack.httpApi.apiEndpoint,
  recipeApiUrl: recipeStack.httpApi.apiEndpoint,
  paperPlaneApiUrl: paperPlaneStack.httpApi.apiEndpoint,
  paperPlaneOriginSecretName: paperPlaneStack.originSecretName,
  description: 'Shared API infrastructure for api.akli.dev with CloudFront',

  tags: {
    Project: 'akli-api',
    Environment: 'production',
    ManagedBy: 'cdk',
  },
});

// Add stack-level tags
cdk.Tags.of(app).add('Owner', 'Akli');
cdk.Tags.of(app).add('CostCenter', 'Website');
