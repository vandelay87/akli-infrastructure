import { SHOULDER_HEIGHT } from '@akli-dev/paper-plane'
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  type AttributeDefinition,
  type GlobalSecondaryIndex,
} from '@aws-sdk/client-dynamodb'
import { BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { createDynamoEntriesStore, ENTRIES_TABLE_SCHEMA, type TableIndex } from './paper-plane-entries-dynamodb'
import { CONTRACT_PAGE_SIZE, describeEntriesStoreContract } from './paper-plane-entries.contract'

const raw = new DynamoDBClient({
  endpoint: process.env.DYNAMODB_ENDPOINT ?? 'http://localhost:8000',
  region: 'eu-west-2',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
})
const client = DynamoDBDocumentClient.from(raw)

const indexes: TableIndex[] = Object.values(ENTRIES_TABLE_SCHEMA.indexes)

const tableDefinition = (TableName: string) =>
  new CreateTableCommand({
    TableName,
    BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [{ AttributeName: ENTRIES_TABLE_SCHEMA.hashKey, KeyType: 'HASH' }],
    AttributeDefinitions: Object.entries(ENTRIES_TABLE_SCHEMA.attributes).map(
      ([AttributeName, AttributeType]): AttributeDefinition => ({ AttributeName, AttributeType }),
    ),
    GlobalSecondaryIndexes: indexes.map(
      (index): GlobalSecondaryIndex => ({
        IndexName: index.name,
        KeySchema: [
          { AttributeName: index.hashKey, KeyType: 'HASH' },
          ...(index.rangeKey ? [{ AttributeName: index.rangeKey, KeyType: 'RANGE' as const }] : []),
        ],
        Projection: {
          ProjectionType: index.projection,
          ...(index.nonKeyAttributes ? { NonKeyAttributes: [...index.nonKeyAttributes] } : {}),
        },
      }),
    ),
  })

const tables: string[] = []

afterAll(async () => {
  await Promise.all(tables.map((TableName) => raw.send(new DeleteTableCommand({ TableName }))))
  raw.destroy()
})

describeEntriesStoreContract('DynamoDB', async (entries, newEntryId) => {
  const tableName = `paper-plane-entries-contract-${tables.length}`
  tables.push(tableName)
  await raw.send(tableDefinition(tableName))
  for (let start = 0; start < entries.length; start += 25) {
    const batch = entries.slice(start, start + 25)
    await client.send(new BatchWriteCommand({ RequestItems: { [tableName]: batch.map((Item) => ({ PutRequest: { Item } })) } }))
  }
  return createDynamoEntriesStore({ client, tableName, newEntryId, pageSize: CONTRACT_PAGE_SIZE, shoulderHeight: SHOULDER_HEIGHT })
})
