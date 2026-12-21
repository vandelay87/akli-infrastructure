import { randomUUID } from 'node:crypto'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'

/**
 * Gives every stored Paper Plane Entry the Entry ID and release height it is
 * missing, so the entries store can stop fixing old Entries on read. Run
 * once by the owner with their own AWS credentials. See the README, "Paper
 * Plane Entry backfill".
 */

export interface BackfillDeps {
  client: DynamoDBDocumentClient
  tableName: string
  newEntryId?: () => string
  shoulderHeight: number
}

async function unlessConditionFails(write: Promise<unknown>): Promise<boolean> {
  try {
    await write
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

const ENTRY_ID_ONLY = {
  UpdateExpression: 'SET entryId = if_not_exists(entryId, :entryId)',
  ConditionExpression: 'attribute_exists(playerId) AND attribute_not_exists(entryId)',
}

const ENTRY_ID_AND_RELEASE_HEIGHT = {
  UpdateExpression: 'SET entryId = if_not_exists(entryId, :entryId), #throw.releaseHeight = if_not_exists(#throw.releaseHeight, :shoulderHeight)',
  ConditionExpression: 'attribute_exists(playerId) AND (attribute_not_exists(entryId) OR attribute_not_exists(#throw.releaseHeight))',
  ExpressionAttributeNames: { '#throw': 'throw' },
}

/** Backfills every Entry in the table and returns how many it changed. */
export async function backfillEntries({ client, tableName, newEntryId = randomUUID, shoulderHeight }: BackfillDeps): Promise<number> {
  let changed = 0
  let startKey: Record<string, unknown> | undefined
  do {
    const page = await client.send(new ScanCommand({
      TableName: tableName,
      ProjectionExpression: 'playerId, entryId, #throw',
      ExpressionAttributeNames: { '#throw': 'throw' },
      ExclusiveStartKey: startKey,
    }))
    for (const item of page.Items ?? []) {
      const hasThrow = item.throw !== undefined
      if (item.entryId !== undefined && (!hasThrow || item.throw.releaseHeight !== undefined)) continue
      const written = await unlessConditionFails(client.send(new UpdateCommand({
        TableName: tableName,
        Key: { playerId: item.playerId },
        ...(hasThrow ? ENTRY_ID_AND_RELEASE_HEIGHT : ENTRY_ID_ONLY),
        ExpressionAttributeValues: { ':entryId': newEntryId(), ...(hasThrow && { ':shoulderHeight': shoulderHeight }) },
      })))
      if (written) changed++
    }
    startKey = page.LastEvaluatedKey
  } while (startKey)
  return changed
}

if (require.main === module) {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' }))
  import('@akli-dev/paper-plane')
    .then(({ SHOULDER_HEIGHT }) => backfillEntries({ client, tableName: 'paper-plane-entries', shoulderHeight: SHOULDER_HEIGHT }))
    .then(
      (changed) => console.log(`Backfilled ${changed} Entries.`),
      (error: unknown) => {
        console.error(error)
        process.exitCode = 1
      },
    )
}
