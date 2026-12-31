import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  type AttributeDefinition,
} from "@aws-sdk/client-dynamodb";
import { afterAll } from "@jest/globals";

import {
  createDynamoRateLimiter,
  RATE_LIMITS_TABLE_SCHEMA,
} from "./paper-plane-rate-limiter-dynamodb";
import { describeRateLimiterContract } from "./paper-plane-rate-limiter.contract";

const client = new DynamoDBClient({
  endpoint: process.env.DYNAMODB_ENDPOINT ?? "http://localhost:8000",
  region: "eu-west-2",
  credentials: { accessKeyId: "local", secretAccessKey: "local" },
});

const tables: string[] = [];

afterAll(async () => {
  await Promise.all(tables.map((TableName) => client.send(new DeleteTableCommand({ TableName }))));
  client.destroy();
});

describeRateLimiterContract("DynamoDB", async () => {
  const tableName = `paper-plane-rate-limits-contract-${tables.length}`;
  tables.push(tableName);
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      BillingMode: "PAY_PER_REQUEST",
      KeySchema: [{ AttributeName: RATE_LIMITS_TABLE_SCHEMA.hashKey, KeyType: "HASH" }],
      AttributeDefinitions: Object.entries(RATE_LIMITS_TABLE_SCHEMA.attributes).map(
        ([AttributeName, AttributeType]): AttributeDefinition => ({ AttributeName, AttributeType }),
      ),
    }),
  );
  return createDynamoRateLimiter({ client, tableName });
});
