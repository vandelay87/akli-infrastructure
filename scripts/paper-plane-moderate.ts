import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { checkDisplayName } from '../functions/paper-plane/paper-plane-names'

/**
 * Paper Plane moderation, run locally by the site owner with their own AWS
 * credentials: delete or rename a leaderboard entry by player ID. See the
 * README, "Paper Plane moderation".
 */

const TABLE_NAME = 'paper-plane-entries'

// The table lives only in eu-west-2 (PaperPlaneStack), whatever region the shell is set to.
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' }))

export interface Outcome {
  code: number
  message: string
}

const noEntry = (playerId: string): Outcome => ({ code: 1, message: `Player ${playerId} has no entry.` })

async function deleteEntry(playerId: string): Promise<Outcome> {
  try {
    const result = await client.send(new DeleteCommand({
      TableName: TABLE_NAME,
      Key: { playerId },
      ConditionExpression: 'attribute_exists(playerId)',
      ReturnValues: 'ALL_OLD',
    }))
    const old = result.Attributes ?? {}
    return { code: 0, message: `Deleted the entry of player ${playerId}: "${old.displayName}", ${old.distance} m.` }
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return noEntry(playerId)
    throw error
  }
}

async function renameEntry(playerId: string, name: string, now: string): Promise<Outcome> {
  const check = checkDisplayName(name)
  if (!check.valid) return { code: 1, message: check.message }
  try {
    await client.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { playerId },
      UpdateExpression: 'SET displayName = :displayName, updatedAt = :now',
      ConditionExpression: 'attribute_exists(playerId)',
      ExpressionAttributeValues: { ':displayName': check.name, ':now': now },
    }))
    return { code: 0, message: `Renamed the entry of player ${playerId} to "${check.name}".` }
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return noEntry(playerId)
    throw error
  }
}

const USAGE = [
  'Usage:',
  '  pnpm paper-plane:moderate delete <playerId>',
  '  pnpm paper-plane:moderate rename <playerId> <new display name>',
].join('\n')

/**
 * Runs one moderation command given its arguments, e.g.
 * `['rename', '<playerId>', 'New', 'Name']`. Exit code 0 on success, 1 when
 * the entry or name is refused, 2 for bad usage.
 */
export async function moderate(args: string[], now: () => string): Promise<Outcome> {
  const [command, playerId, ...rest] = args
  if (command === 'delete' && playerId && rest.length === 0) return deleteEntry(playerId)
  if (command === 'rename' && playerId) return renameEntry(playerId, rest.join(' '), now())
  return { code: 2, message: USAGE }
}

if (require.main === module) {
  moderate(process.argv.slice(2), () => new Date().toISOString()).then(
    ({ code, message }) => {
      if (code === 0) console.log(message)
      else console.error(message)
      process.exitCode = code
    },
    (error: unknown) => {
      console.error(error)
      process.exitCode = 1
    },
  )
}
