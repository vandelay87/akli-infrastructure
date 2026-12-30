import {
  ConditionalCheckFailedException,
  UpdateItemCommand,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";

import type { RateLimiter } from "./paper-plane-rate-limiter";
import { windowOf } from "./paper-plane-rate-limiter";

/** The `paper-plane-rate-limits` table's key and expiry, as `paper_plane.tf` declares them. */
export const RATE_LIMITS_TABLE_SCHEMA = {
  hashKey: "key",
  attributes: { key: "S" },
  ttlAttribute: "expiresAt",
} as const satisfies {
  hashKey: string;
  attributes: Record<string, "S" | "N">;
  ttlAttribute: string;
};

export interface DynamoRateLimiterConfig {
  client: DynamoDBClient;
  tableName: string;
}

/** Each key's count for a window is its own item, which DynamoDB's TTL clears once the window is past. */
export const createDynamoRateLimiter = ({
  client,
  tableName,
}: DynamoRateLimiterConfig): RateLimiter => {
  return {
    async take(key, limit, nowMs) {
      const window = windowOf(limit, nowMs);
      try {
        await client.send(
          new UpdateItemCommand({
            TableName: tableName,
            Key: { [RATE_LIMITS_TABLE_SCHEMA.hashKey]: { S: `${key}#${window.start}` } },
            UpdateExpression:
              "ADD #count :one SET #expiresAt = if_not_exists(#expiresAt, :expiresAt)",
            ConditionExpression: "attribute_not_exists(#count) OR #count < :limit",
            ExpressionAttributeNames: {
              "#count": "count",
              "#expiresAt": RATE_LIMITS_TABLE_SCHEMA.ttlAttribute,
            },
            ExpressionAttributeValues: {
              ":one": { N: "1" },
              ":limit": { N: String(limit.max) },
              // Kept a window past its end, since TTL deletion is only approximate.
              ":expiresAt": { N: String(Math.ceil((window.end + window.windowMs) / 1000)) },
            },
          }),
        );
        return { allowed: true };
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException)
          return { allowed: false, retryAfterSeconds: window.secondsLeft };
        throw error;
      }
    },
  };
};
