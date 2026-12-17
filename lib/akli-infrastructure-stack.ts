import * as path from 'path'
import type { StackProps} from 'aws-cdk-lib';
import { Stack, CfnOutput, Duration, SecretValue, Fn } from 'aws-cdk-lib'
import type * as certificatemanager from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import type * as s3 from 'aws-cdk-lib/aws-s3'
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager'
import type { Construct } from 'constructs'
import { createCachePolicy, createImageCachePolicy, createSecurityHeadersPolicy } from './cdn-policies'
import { createHardenedAppBucket, grantCloudFrontRead } from './s3-policies'
import { retain } from './utils'

interface AkliInfrastructureStackProps extends StackProps {
  hostedZone: route53.IHostedZone
  certificate: certificatemanager.ICertificate
}

export class AkliInfrastructureStack extends Stack {
  public readonly siteBucket: s3.Bucket
  public readonly pokedexBucket: s3.IBucket
  public readonly sandboxBucket: s3.IBucket
  public readonly storybookBucket: s3.IBucket
  public readonly paperPlaneBucket: s3.IBucket
  public readonly pokedexDeployRole: iam.IRole
  public readonly sandboxDeployRole: iam.IRole
  public readonly storybookDeployRole: iam.IRole
  public readonly paperPlaneDeployRole: iam.IRole

  constructor(scope: Construct, id: string, props: AkliInfrastructureStackProps) {
    super(scope, id, props)

    const { hostedZone, certificate } = props

    this.terminationProtection = false

    const DOMAIN_NAME = 'akli.dev'
    const WWW_DOMAIN_NAME = `www.${DOMAIN_NAME}`

    new secretsmanager.Secret(this, 'CdkDefaultAccount', {
      secretName: 'CDK_DEFAULT_ACCOUNT',
      secretStringValue: SecretValue.unsafePlainText(process.env.CDK_DEFAULT_ACCOUNT || ''),
    });
    new secretsmanager.Secret(this, 'CdkDefaultRegion', {
      secretName: 'CDK_DEFAULT_REGION',
      secretStringValue: SecretValue.unsafePlainText(process.env.CDK_DEFAULT_REGION || ''),
    });

    this.siteBucket = createHardenedAppBucket(this, 'SiteBucket')

    const originAccessControl = new cloudfront.S3OriginAccessControl(this, 'SiteOAC', {
      description: `OAC for ${DOMAIN_NAME}`,
    })

    const pokedexBucket = createHardenedAppBucket(this, 'PokedexBucket')
    this.pokedexBucket = pokedexBucket

    const sandboxBucket = createHardenedAppBucket(this, 'SandboxBucket')
    this.sandboxBucket = sandboxBucket

    const storybookBucket = createHardenedAppBucket(this, 'StorybookBucket')
    this.storybookBucket = storybookBucket

    const paperPlaneBucket = createHardenedAppBucket(this, 'PaperPlaneBucket')
    this.paperPlaneBucket = paperPlaneBucket

    const securityHeadersPolicy = createSecurityHeadersPolicy(this)

    const imageCachePolicy = createImageCachePolicy(this)

    // ~$0.06/100K requests at 256 MB
    const ssrFunction = new NodejsFunction(this, 'SsrFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: path.join(__dirname, '..', 'lambda', 'ssr-handler.ts'),
      handler: 'handler',
      memorySize: 256,
      timeout: Duration.seconds(10),
      description: 'SSR renderer for akli.dev — placeholder handler until the React server bundle is deployed',
    })

    // Lambda Function URL — AWS_IAM auth, CloudFront signs requests via OAC
    const ssrFunctionUrl = ssrFunction.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.AWS_IAM,
      invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
    })

    // Terraform adopts the function and its URL (spec 0001). Only its role
    // and invoke permissions are recreated.
    retain(ssrFunction, ssrFunctionUrl)

    const ssrCachePolicy = createCachePolicy(this, 'SsrCachePolicy', {
      cachePolicyName: 'SsrCachePolicy',
      defaultTtl: Duration.seconds(60),
    })

    const s3Origin = origins.S3BucketOrigin.withOriginAccessControl(this.siteBucket, {
      originAccessControl: originAccessControl,
    })

    // OAC for Lambda — CloudFront signs requests so AWS_IAM auth passes
    const lambdaOac = new cloudfront.CfnOriginAccessControl(this, 'LambdaOAC', {
      originAccessControlConfig: {
        name: 'LambdaFunctionUrlOAC',
        originAccessControlOriginType: 'lambda',
        signingBehavior: 'always',
        signingProtocol: 'sigv4',
      },
    })

    // Use HttpOrigin for the Function URL domain — OAC is attached via L1 override below
    const functionUrlOrigin = new origins.HttpOrigin(
      Fn.select(2, Fn.split('/', ssrFunctionUrl.url)),
    )

    const ssrOriginGroup = new origins.OriginGroup({
      primaryOrigin: functionUrlOrigin,
      fallbackOrigin: s3Origin,
      fallbackStatusCodes: [500, 502, 503, 504],
    })

    const staticAssetBehavior: cloudfront.BehaviorOptions = {
      origin: s3Origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: securityHeadersPolicy,
      compress: true,
    }

    const staticFileExtensions = [
      '*.js', '*.css', '*.ico', '*.svg', '*.webp',
      '*.woff2', '*.png', '*.jpg', '*.json', '*.xml', '*.txt', '*.pdf', '*.webmanifest',
    ]

    const staticAssetBehaviors: Record<string, cloudfront.BehaviorOptions> = {}
    for (const pattern of staticFileExtensions) {
      staticAssetBehaviors[pattern] = staticAssetBehavior
    }

    const distribution = new cloudfront.Distribution(this, 'SiteDistribution', {
      defaultRootObject: 'index.html',
      domainNames: [DOMAIN_NAME, WWW_DOMAIN_NAME],
      certificate,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: ssrOriginGroup,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: ssrCachePolicy,
        responseHeadersPolicy: securityHeadersPolicy,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        compress: true,
      },
      additionalBehaviors: {
        ...staticAssetBehaviors,
        'images/*': {
          origin: s3Origin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: imageCachePolicy,
          responseHeadersPolicy: securityHeadersPolicy,
        },
      },
    })

    // Attach Lambda OAC to the Function URL origin via L1 escape hatch.
    // FunctionUrlOrigin + OriginGroup doesn't propagate OAC to CloudFormation.
    // Origin index 0 is the Lambda Function URL (primary in the OriginGroup).
    const cfnDistribution = distribution.node.defaultChild as cloudfront.CfnDistribution
    cfnDistribution.addPropertyOverride(
      'DistributionConfig.Origins.0.OriginAccessControlId',
      lambdaOac.attrId,
    )

    // Grant CloudFront access to Lambda Function URL via OAC
    ssrFunction.addPermission('CloudFrontOACInvokeFunctionUrl', {
      principal: new iam.ServicePrincipal('cloudfront.amazonaws.com'),
      action: 'lambda:InvokeFunctionUrl',
      sourceArn: `arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`,
    })
    ssrFunction.addPermission('CloudFrontOACInvokeFunction', {
      principal: new iam.ServicePrincipal('cloudfront.amazonaws.com'),
      action: 'lambda:InvokeFunction',
      sourceArn: `arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`,
    })

    // Grant CloudFront access to S3 bucket
    grantCloudFrontRead(this.siteBucket, distribution, this.account)

    // DNS A record for apex domain
    const siteRecord = new route53.ARecord(this, 'SiteAliasRecord', {
      zone: hostedZone,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
    })

    // DNS A record for www subdomain
    const wwwSiteRecord = new route53.ARecord(this, 'WWWSiteAliasRecord', {
      zone: hostedZone,
      recordName: 'www',
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
    })

    // GitHub OIDC provider — one per account, reused by every per-app deploy Role below.
    // Uses the native AWS::IAM::OIDCProvider resource (iam.OidcProviderNative) rather than the
    // legacy iam.OpenIdConnectProvider, which CDK's own docs mark backward-compatibility-only and
    // which is backed by a Lambda custom resource holding a broad Resource: "*" IAM grant.
    //
    // Two intermediate CA thumbprints, both required — GitHub's OIDC token endpoint can present
    // either one depending on which issued the current leaf cert, and AWS validates against
    // whichever is configured. Confirmed current per GitHub's own OIDC changelog post:
    // https://github.blog/changelog/2023-06-27-github-actions-update-on-oidc-integration-with-aws/
    // ("either can be returned by our servers, requiring customers to trust both").
    const githubOidcProvider = new iam.OidcProviderNative(this, 'GitHubOidcProvider', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
      thumbprints: [
        '6938fd4d98bab03faadb97b34396831e3780aea1',
        '1c58a3a8518e8759bf075b76b750d4f2df264fcd',
      ],
    })

    // Takes the full `sub` claim, not a bare repo name — GitHub's `sub_claim_prefix` format is a
    // per-repo platform default (classic `repo:owner/repo` vs. newer ID-embedded
    // `repo:owner@id/repo@id`), not derivable from the repo name. Before adding a new call site,
    // verify the actual value with `gh api repos/vandelay87/<repo>/actions/oidc/customization/sub`
    // — don't guess (see storybookDeployRole below for why).
    const githubDeployPrincipal = (sub: string): iam.OpenIdConnectPrincipal =>
      new iam.OpenIdConnectPrincipal(githubOidcProvider, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': sub,
        },
      })

    const s3AppAccessStatement = (bucket: s3.IBucket): iam.PolicyStatement =>
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject', 's3:ListBucket'],
        resources: [bucket.bucketArn, `${bucket.bucketArn}/*`],
      })

    const cloudfrontInvalidationStatement = (): iam.PolicyStatement =>
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['cloudfront:CreateInvalidation'],
        resources: [`arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`],
      })

    // Per-app GitHub Actions deploy Roles — OIDC-federated
    const personalWebsiteDeployRole = new iam.Role(this, 'PersonalWebsiteDeployRole', {
      roleName: 'personal-website-deploy',
      assumedBy: githubDeployPrincipal('repo:vandelay87/personal-website:ref:refs/heads/main'),
      description: 'GitHub Actions OIDC deploy role for personal-website',
    })
    personalWebsiteDeployRole.addToPolicy(s3AppAccessStatement(this.siteBucket))
    personalWebsiteDeployRole.addToPolicy(cloudfrontInvalidationStatement())
    personalWebsiteDeployRole.addToPolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['lambda:UpdateFunctionCode', 'lambda:GetFunction'],
      resources: [ssrFunction.functionArn],
    }))

    const pokedexDeployRole = new iam.Role(this, 'PokedexDeployRole', {
      roleName: 'pokedex-deploy',
      assumedBy: githubDeployPrincipal('repo:vandelay87/pokedex:ref:refs/heads/main'),
      description: 'GitHub Actions OIDC deploy role for pokedex',
    })
    pokedexDeployRole.addToPolicy(s3AppAccessStatement(pokedexBucket))
    this.pokedexDeployRole = pokedexDeployRole

    const sandboxDeployRole = new iam.Role(this, 'SandboxDeployRole', {
      roleName: 'sandbox-deploy',
      assumedBy: githubDeployPrincipal('repo:vandelay87/sand-box:ref:refs/heads/main'),
      description: 'GitHub Actions OIDC deploy role for sand-box',
    })
    sandboxDeployRole.addToPolicy(s3AppAccessStatement(sandboxBucket))
    this.sandboxDeployRole = sandboxDeployRole

    const storybookDeployRole = new iam.Role(this, 'StorybookDeployRole', {
      roleName: 'storybook-deploy',
      // ID-embedded sub_claim_prefix — akli-ui is newer than GitHub's cutover to this format.
      // Verified via CloudTrail against a real AssumeRoleWithWebIdentity denial (#253).
      assumedBy: githubDeployPrincipal('repo:vandelay87@20014244/akli-ui@1343905357:ref:refs/heads/main'),
      description: 'GitHub Actions OIDC deploy role for storybook',
    })
    storybookDeployRole.addToPolicy(s3AppAccessStatement(storybookBucket))
    this.storybookDeployRole = storybookDeployRole

    const paperPlaneDeployRole = new iam.Role(this, 'PaperPlaneDeployRole', {
      roleName: 'paper-plane-deploy',
      // ID-embedded sub_claim_prefix, verified via
      // `gh api repos/vandelay87/paper-plane/actions/oidc/customization/sub` (#284).
      assumedBy: githubDeployPrincipal('repo:vandelay87@20014244/paper-plane@1476562557:ref:refs/heads/main'),
      description: 'GitHub Actions OIDC deploy role for paper-plane',
    })
    paperPlaneDeployRole.addToPolicy(s3AppAccessStatement(paperPlaneBucket))
    this.paperPlaneDeployRole = paperPlaneDeployRole

    // Adopted by Terraform (spec 0001). The roles' CDK inline policies are
    // not. Terraform writes its own, and these go with the stack.
    retain(
      distribution,
      siteRecord,
      wwwSiteRecord,
      githubOidcProvider,
      personalWebsiteDeployRole,
      pokedexDeployRole,
      sandboxDeployRole,
      storybookDeployRole,
      paperPlaneDeployRole,
    )

    // IAM user for CDK GitHub Actions (separate user for infrastructure)
    const cdkUser = new iam.User(this, 'CDKGitHubActionsUser', {
      userName: 'cdk-github-actions',
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('AdministratorAccess'), // CDK bootstrap requires IAM permissions
      ],
    })

    // Access key for CDK GitHub Actions - stored in Secrets Manager
    const cdkAccessKey = new iam.AccessKey(this, 'CDKGitHubActionsAccessKey', {
      user: cdkUser,
    })

    // Store CDK GitHub Actions credentials in Secrets Manager
    new secretsmanager.Secret(this, 'CDKGitHubActionsCredentials', {
      secretName: 'cdk-github-actions-credentials',
      secretObjectValue: {
        accessKeyId: SecretValue.unsafePlainText(cdkAccessKey.accessKeyId),
        secretAccessKey: cdkAccessKey.secretAccessKey,
      },
      description: 'CDK GitHub Actions credentials',
    })

    new CfnOutput(this, 'FunctionUrl', {
      value: ssrFunctionUrl.url,
      description: 'Lambda Function URL for SSR streaming',
    })

    new CfnOutput(this, 'SsrFunctionName', {
      value: ssrFunction.functionName,
      description: 'SSR Lambda function name',
    })

    new CfnOutput(this, 'SsrFunctionArn', {
      value: ssrFunction.functionArn,
      description: 'SSR Lambda function ARN',
    })

    new CfnOutput(this, 'BucketName', {
      value: this.siteBucket.bucketName,
      description: 'S3 bucket name',
    })

    new CfnOutput(this, 'DistributionId', {
      value: distribution.distributionId,
      description: 'CloudFront distribution ID',
    })

    new CfnOutput(this, 'WebsiteUrl', {
      value: `https://${DOMAIN_NAME}`,
      description: 'Website URL',
    })

    new CfnOutput(this, 'WWWWebsiteUrl', {
      value: `https://${WWW_DOMAIN_NAME}`,
      description: 'WWW Website URL',
    })

    new CfnOutput(this, 'CDKGitHubActionsSecretsManagerName', {
      value: 'cdk-github-actions-credentials',
      description: 'Secrets Manager secret name for CDK GitHub Actions credentials',
    })

    new CfnOutput(this, 'PersonalWebsiteDeployRoleArn', {
      value: personalWebsiteDeployRole.roleArn,
      description: 'IAM Role ARN for personal-website GitHub Actions OIDC deploys',
    })

    new CfnOutput(this, 'PokedexDeployRoleArn', {
      value: pokedexDeployRole.roleArn,
      description: 'IAM Role ARN for pokedex GitHub Actions OIDC deploys',
    })

    new CfnOutput(this, 'SandboxDeployRoleArn', {
      value: sandboxDeployRole.roleArn,
      description: 'IAM Role ARN for sand-box GitHub Actions OIDC deploys',
    })

    new CfnOutput(this, 'StorybookDeployRoleArn', {
      value: storybookDeployRole.roleArn,
      description: 'IAM Role ARN for storybook GitHub Actions OIDC deploys',
    })

    new CfnOutput(this, 'PaperPlaneDeployRoleArn', {
      value: paperPlaneDeployRole.roleArn,
      description: 'IAM Role ARN for paper-plane GitHub Actions OIDC deploys',
    })
  }
}
