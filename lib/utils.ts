import type { StackProps } from 'aws-cdk-lib';
import { RemovalPolicy, Tags } from 'aws-cdk-lib'
import type { CfnStage, HttpApi } from 'aws-cdk-lib/aws-apigatewayv2'
import type { Construct } from 'constructs'

export function applyStackTags(scope: Construct, props?: StackProps): void {
  if (props?.tags) {
    for (const [key, value] of Object.entries(props.tags)) {
      Tags.of(scope).add(key, value)
    }
  }
}

/** Steady requests per second, and how many can arrive at once above that. */
export interface StageThrottle {
  readonly rateLimit: number
  readonly burstLimit: number
}

/** What a public HTTP API may take before API Gateway answers 429. */
export const DEFAULT_API_THROTTLE: StageThrottle = { rateLimit: 20, burstLimit: 40 }

/**
 * Hard ceiling on what an HTTP API can cost. Set on the stage, so it also
 * covers direct execute-api calls that skip CloudFront. Over it, API Gateway
 * answers 429. HttpApiProps has no stage throttle, so this sets it on the
 * default stage the API already creates.
 */
export function throttleDefaultStage(api: HttpApi, throttle: StageThrottle): void {
  const defaultStage = api.defaultStage!.node.defaultChild as CfnStage
  defaultStage.defaultRouteSettings = {
    throttlingRateLimit: throttle.rateLimit,
    throttlingBurstLimit: throttle.burstLimit,
  }
}

/**
 * Keeps a resource in AWS when its stack is deleted or it is replaced. Spec
 * 0001's cutover deletes every CDK stack after Terraform has taken over, so
 * everything Terraform adopted, and the old buckets it copies from, must be
 * left behind rather than deleted with the stack.
 */
export function retain(...resources: Array<{ applyRemovalPolicy(policy: RemovalPolicy): void }>): void {
  for (const resource of resources) resource.applyRemovalPolicy(RemovalPolicy.RETAIN)
}
