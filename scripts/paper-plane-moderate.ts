import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { EntriesStore } from '../functions/paper-plane/paper-plane-entries'
import { createDynamoEntriesStore } from '../functions/paper-plane/paper-plane-entries-dynamodb'
import { checkDisplayName } from '../functions/paper-plane/paper-plane-names'

/**
 * Paper Plane moderation, run locally by the site owner with their own AWS
 * credentials: delete or rename a leaderboard entry by player ID. See the
 * README, "Paper Plane moderation".
 */

export interface ModerationDeps {
  entries: EntriesStore
  now: () => string
}

export interface Outcome {
  code: number
  message: string
}

const noEntry = (playerId: string): Outcome => ({ code: 1, message: `Player ${playerId} has no entry.` })

async function deleteEntry(entries: EntriesStore, playerId: string): Promise<Outcome> {
  const old = await entries.deleteEntry(playerId)
  if (!old) return noEntry(playerId)
  return { code: 0, message: `Deleted the entry of player ${playerId}: "${old.displayName}", ${old.distance} m.` }
}

async function renameEntry(entries: EntriesStore, playerId: string, name: string, now: string): Promise<Outcome> {
  const check = checkDisplayName(name)
  if (!check.valid) return { code: 1, message: check.message }
  if (!(await entries.rename(playerId, check.name, now))) return noEntry(playerId)
  return { code: 0, message: `Renamed the entry of player ${playerId} to "${check.name}".` }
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
export async function moderate(args: string[], { entries, now }: ModerationDeps): Promise<Outcome> {
  const [command, playerId, ...rest] = args
  if (command === 'delete' && playerId && rest.length === 0) return deleteEntry(entries, playerId)
  if (command === 'rename' && playerId) return renameEntry(entries, playerId, rest.join(' '), now())
  return { code: 2, message: USAGE }
}

if (require.main === module) {
  // The table lives only in eu-west-2, whatever region the shell is set to.
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' }))
  import('@akli-dev/paper-plane')
    .then(({ SHOULDER_HEIGHT }) => {
      const entries = createDynamoEntriesStore({ client, tableName: 'paper-plane-entries', shoulderHeight: SHOULDER_HEIGHT })
      return moderate(process.argv.slice(2), { entries, now: () => new Date().toISOString() })
    })
    .then(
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
