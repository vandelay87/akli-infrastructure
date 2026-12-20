import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { createDynamoRateLimiter } from './paper-plane-rate-limiter-dynamodb'

export type { Allowance, Limit } from './paper-plane-rate-limiter'

const limiter = createDynamoRateLimiter({
  client: new DynamoDBClient({}),
  tableName: process.env.RATE_LIMIT_TABLE_NAME ?? '',
})

export const take = limiter.take
