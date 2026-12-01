import { ConditionalCheckFailedException, DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb'

/**
 * Fixed-window rate limits for leaderboard writes. Each key (a player ID or
 * an IP) gets a counter per window, stored in its own item so a new window
 * starts from zero. DynamoDB's TTL clears the items of past windows.
 */

const client = new DynamoDBClient({})
const TABLE_NAME = process.env.RATE_LIMIT_TABLE_NAME ?? ''

export interface Limit {
  /** Requests allowed per window. */
  max: number
  windowSeconds: number
}

export type Allowance = { allowed: true } | { allowed: false; retryAfterSeconds: number }

/**
 * Counts one request against `key`, unless the key has already used up its
 * window, in which case the request is not counted and the result says how
 * long until the window ends.
 */
export async function take(key: string, limit: Limit, nowMs: number): Promise<Allowance> {
  const windowMs = limit.windowSeconds * 1000
  const windowStart = Math.floor(nowMs / windowMs) * windowMs
  const windowEnd = windowStart + windowMs
  try {
    await client.send(new UpdateItemCommand({
      TableName: TABLE_NAME,
      Key: { key: { S: `${key}#${windowStart}` } },
      UpdateExpression: 'ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expiresAt)',
      ConditionExpression: 'attribute_not_exists(#count) OR #count < :limit',
      ExpressionAttributeNames: { '#count': 'count' },
      ExpressionAttributeValues: {
        ':one': { N: '1' },
        ':limit': { N: String(limit.max) },
        // Kept a window past its end, since TTL deletion is only approximate.
        ':expiresAt': { N: String(Math.ceil((windowEnd + windowMs) / 1000)) },
      },
    }))
    return { allowed: true }
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      return { allowed: false, retryAfterSeconds: Math.ceil((windowEnd - nowMs) / 1000) }
    }
    throw error
  }
}
