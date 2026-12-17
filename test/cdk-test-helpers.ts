import type { Template } from 'aws-cdk-lib/assertions'

export type CfnResource = { Type: string; Properties: Record<string, unknown>; DeletionPolicy?: string; UpdateReplacePolicy?: string }

function resourceEntriesByLogicalIdPrefix(template: Template, type: string, idPrefix: string): Array<[string, CfnResource]> {
  return Object.entries(template.toJSON().Resources as Record<string, CfnResource>).filter(
    ([logicalId, r]) => r.Type === type && logicalId.startsWith(idPrefix),
  )
}

// Finds the [logicalId, resource] entry for the given CFN type whose logical ID starts
// with idPrefix. CDK appends an 8-character hash to the construct ID to form the logical
// ID (e.g. construct ID 'PokedexBucket' -> logical ID 'PokedexBucketAB12CD34'), so an
// exact-match lookup would never succeed. Pass '' as idPrefix to match on type alone.
export function findResourceEntryByLogicalIdPrefix(template: Template, type: string, idPrefix: string): [string, CfnResource] {
  const entries = resourceEntriesByLogicalIdPrefix(template, type, idPrefix)
  if (entries.length === 0) throw new Error(`${type} with logical ID prefix "${idPrefix}" not found in template`)
  if (entries.length > 1) {
    throw new Error(
      `Multiple ${type} resources match logical ID prefix "${idPrefix}": ${entries.map(([id]) => id).join(', ')}`,
    )
  }
  return entries[0]
}

/** True if `logicalId` appears anywhere inside the (Ref / Fn::GetAtt / Fn::Join / Fn::Sub) structure of `value`. */
export function referencesLogicalId(value: unknown, logicalId: string): boolean {
  return JSON.stringify(value).includes(logicalId)
}

export function statementActions(statement: { Action?: unknown }): string[] {
  const { Action: action } = statement
  if (action === undefined) return []
  return (Array.isArray(action) ? action : [action]) as string[]
}

export function findStatementByAction(statements: Record<string, unknown>[], action: string): Record<string, unknown> | undefined {
  return statements.find((s) => statementActions(s).includes(action))
}

export type CfnPolicyStatement = {
  Sid?: string
  Effect: string
  Principal?: '*' | { Service?: string | string[]; AWS?: unknown }
  Action?: string | string[]
  Resource?: unknown
  Condition?: Record<string, Record<string, unknown>>
}

export type CfnOrigin = {
  Id: string
  DomainName?: Record<string, unknown>
  S3OriginConfig?: unknown
  CustomOriginConfig?: unknown
  OriginAccessControlId?: { 'Fn::GetAtt'?: [string, string] }
}

export type CfnCacheBehavior = {
  PathPattern: string
  TargetOriginId: string
  AllowedMethods?: string[]
  Compress?: boolean
  ViewerProtocolPolicy?: string
  CachePolicyId?: { Ref?: string }
  ResponseHeadersPolicyId?: { Ref?: string }
  FunctionAssociations?: Array<{ EventType: string; FunctionARN: unknown }>
}

export type CfnDefaultCacheBehavior = Omit<CfnCacheBehavior, 'PathPattern'>

export type CfnDistributionConfig = {
  Aliases?: string[]
  Origins?: CfnOrigin[]
  CacheBehaviors?: CfnCacheBehavior[]
  DefaultCacheBehavior?: CfnDefaultCacheBehavior
  ViewerCertificate?: { AcmCertificateArn?: unknown; SslSupportMethod?: string; MinimumProtocolVersion?: string }
  CustomErrorResponses?: Array<Record<string, unknown>>
  DefaultRootObject?: string
  OriginGroups?: { Items: Array<{ Members: { Items: Array<{ OriginId: string }> } }> }
}

/** The template's sole AWS::CloudFront::Distribution. */
export function cfnDistribution(template: Template): CfnResource {
  return findResourceEntryByLogicalIdPrefix(template, 'AWS::CloudFront::Distribution', '')[1]
}

export function distributionConfig(dist: CfnResource): CfnDistributionConfig {
  return dist.Properties.DistributionConfig as CfnDistributionConfig
}

export function originForBehavior(
  config: CfnDistributionConfig,
  behavior: { TargetOriginId: string } | undefined,
): CfnOrigin | undefined {
  return config.Origins?.find((o) => o.Id === behavior?.TargetOriginId)
}

export function bucketPolicyStatements(template: Template, bucketIdPrefix: string): CfnPolicyStatement[] {
  const [, policy] = findResourceEntryByLogicalIdPrefix(template, 'AWS::S3::BucketPolicy', `${bucketIdPrefix}Policy`)
  return (policy.Properties.PolicyDocument as { Statement: CfnPolicyStatement[] }).Statement
}

export function isCloudFrontServicePrincipal(statement: CfnPolicyStatement): boolean {
  if (statement.Principal === undefined || statement.Principal === '*') return false
  const service = statement.Principal.Service
  return Array.isArray(service) ? service.includes('cloudfront.amazonaws.com') : service === 'cloudfront.amazonaws.com'
}

export function isWildcardAllow(statement: CfnPolicyStatement): boolean {
  if (statement.Effect !== 'Allow') return false
  return statement.Principal === '*' || statement.Principal?.AWS === '*'
}

export function sourceArnCondition(statement: CfnPolicyStatement): 'StringEquals' | 'StringLike' | undefined {
  for (const operator of ['StringEquals', 'StringLike'] as const) {
    const block = statement.Condition?.[operator]
    const value = block?.['aws:SourceArn'] ?? block?.['AWS:SourceArn']
    if (value !== undefined && value !== null) return operator
  }
  return undefined
}

/** Statements added by `createCrossStackOacOrigin`: CloudFront principal with a `StringLike` SourceArn condition. */
export function crossStackCloudFrontStatements(statements: CfnPolicyStatement[]): CfnPolicyStatement[] {
  return statements.filter((s) => isCloudFrontServicePrincipal(s) && sourceArnCondition(s) === 'StringLike')
}

/**
 * Every resource of `type` (optionally narrowed by logical ID prefix) keeps
 * `Retain` for both deletion and replacement, so deleting the CDK stack at the
 * Terraform cutover leaves it in place. Fails if nothing matches.
 */
export function expectRetained(template: Template, type: string, idPrefix = ''): void {
  const resources = resourceEntriesByLogicalIdPrefix(template, type, idPrefix)
  expect(resources.length).toBeGreaterThan(0)
  for (const [logicalId, r] of resources) {
    expect({ logicalId, DeletionPolicy: r.DeletionPolicy, UpdateReplacePolicy: r.UpdateReplacePolicy }).toEqual({
      logicalId,
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    })
  }
}

/** No bucket in the template can be emptied by CDK's auto-delete custom resource. */
export function expectNoAutoDeleteObjects(template: Template): void {
  template.resourceCountIs('Custom::S3AutoDeleteObjects', 0)
  const buckets = Object.values(template.findResources('AWS::S3::Bucket')) as CfnResource[]
  for (const bucket of buckets) {
    expect(bucket.Properties?.Tags ?? []).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ Key: 'aws-cdk:auto-delete-objects' })]),
    )
  }
}
