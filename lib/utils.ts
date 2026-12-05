import type { StackProps } from 'aws-cdk-lib';
import { Tags } from 'aws-cdk-lib'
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
