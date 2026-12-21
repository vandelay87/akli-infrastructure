import { randomUUID } from 'node:crypto'
import { SHOULDER_HEIGHT } from '@akli-dev/paper-plane'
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

/** Backfills every Entry in the table and returns how many it changed. */
export async function backfillEntries({ client, tableName, newEntryId = randomUUID }: BackfillDeps): Promise<number> {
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
        UpdateExpression: hasThrow
          ? 'SET entryId = if_not_exists(entryId, :entryId), #throw.releaseHeight = if_not_exists(#throw.releaseHeight, :shoulderHeight)'
          : 'SET entryId = if_not_exists(entryId, :entryId)',
        ConditionExpression: hasThrow
          ? 'attribute_exists(playerId) AND (attribute_not_exists(entryId) OR attribute_not_exists(#throw.releaseHeight))'
          : 'attribute_exists(playerId) AND attribute_not_exists(entryId)',
        ExpressionAttributeNames: hasThrow ? { '#throw': 'throw' } : undefined,
        ExpressionAttributeValues: hasThrow ? { ':entryId': newEntryId(), ':shoulderHeight': SHOULDER_HEIGHT } : { ':entryId': newEntryId() },
      })))
      if (written) changed++
    }
    startKey = page.LastEvaluatedKey
  } while (startKey)
  return changed
}

if (require.main === module) {
  // The table lives only in eu-west-2, whatever region the shell is set to.
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' }))
  backfillEntries({ client, tableName: 'paper-plane-entries' }).then(
    (changed) => console.log(`Backfilled ${changed} Entries.`),
    (error: unknown) => {
      console.error(error)
      process.exitCode = 1
    },
  )
}
