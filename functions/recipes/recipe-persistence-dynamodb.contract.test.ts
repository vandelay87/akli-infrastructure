import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  type AttributeDefinition,
  type GlobalSecondaryIndex,
} from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll } from "@jest/globals";

import { createDynamoRecipePersistence, RECIPES_TABLE_SCHEMA } from "./recipe-persistence-dynamodb";
import {
  CONTRACT_PAGE_SIZE,
  describeRecipePersistenceContract,
} from "./recipe-persistence.contract";

const raw = new DynamoDBClient({
  endpoint: process.env.DYNAMODB_ENDPOINT ?? "http://localhost:8000",
  region: "eu-west-2",
  credentials: { accessKeyId: "local", secretAccessKey: "local" },
});
const client = DynamoDBDocumentClient.from(raw);

const indexes = Object.values(RECIPES_TABLE_SCHEMA.indexes);
const keyAttributes = [
  ...new Set([
    RECIPES_TABLE_SCHEMA.hashKey,
    ...indexes.flatMap((index) =>
      "rangeKey" in index ? [index.hashKey, index.rangeKey] : [index.hashKey],
    ),
  ]),
];

const tableDefinition = (TableName: string) =>
  new CreateTableCommand({
    TableName,
    BillingMode: "PAY_PER_REQUEST",
    KeySchema: [{ AttributeName: RECIPES_TABLE_SCHEMA.hashKey, KeyType: "HASH" }],
    AttributeDefinitions: keyAttributes.map((AttributeName): AttributeDefinition => ({
      AttributeName,
      AttributeType: "S",
    })),
    GlobalSecondaryIndexes: indexes.map((index): GlobalSecondaryIndex => ({
      IndexName: index.name,
      KeySchema: [
        { AttributeName: index.hashKey, KeyType: "HASH" },
        ...("rangeKey" in index
          ? [{ AttributeName: index.rangeKey, KeyType: "RANGE" as const }]
          : []),
      ],
      Projection: { ProjectionType: index.projection },
    })),
  });

const tables: string[] = [];

afterAll(async () => {
  await Promise.all(tables.map((TableName) => raw.send(new DeleteTableCommand({ TableName }))));
  raw.destroy();
});

describeRecipePersistenceContract("DynamoDB", async (rows) => {
  const tableName = `recipes-contract-${tables.length}`;
  tables.push(tableName);
  await raw.send(tableDefinition(tableName));
  for (let start = 0; start < rows.length; start += 25) {
    const batch = rows.slice(start, start + 25);
    await client.send(
      new BatchWriteCommand({
        RequestItems: { [tableName]: batch.map((Item) => ({ PutRequest: { Item } })) },
      }),
    );
  }
  return {
    ...createDynamoRecipePersistence({
      client,
      s3: new S3Client({ region: "eu-west-2" }),
      tableName,
      bucketName: "unused",
      pageSize: CONTRACT_PAGE_SIZE,
    }),
    storedRow: async (id: string) =>
      (
        await client.send(
          new GetCommand({ TableName: tableName, Key: { id }, ConsistentRead: true }),
        )
      ).Item,
  };
});
