import type { Silhouette } from '@akli-dev/paper-plane'
import { CALM_CONDITIONS, deriveSilhouette, SIMULATION_VERSION, simulateFlight } from '@akli-dev/paper-plane'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { EntriesStore, Rescored, StoredEntry } from './paper-plane-entries'
import { createDynamoEntriesStore } from './paper-plane-entries-dynamodb'
import type { StoredEntry as LegacyStoredEntry } from './paper-plane-store'

/**
 * Rescoring: flying entries again under the pinned physics. `terraform apply`
 * runs `handler` whenever the pinned `@akli-dev/paper-plane` version or this
 * function's code changes (see the README, "Paper Plane releases"). Entries already
 * flown under the pinned physics are left alone, so running it again changes
 * nothing.
 */

function reflown(entry: StoredEntry): Rescored {
  return {
    distance: simulateFlight(entry.design, entry.throw, CALM_CONDITIONS).distance,
    silhouette: deriveSilhouette(entry.design),
    simulationVersion: SIMULATION_VERSION,
  }
}

/** Point by point, since DynamoDB does not keep a map's key order. */
function sameSilhouette(a: Silhouette | undefined, b: Silhouette): boolean {
  return a?.wing?.length === b.wing.length && a.wing.every((point, i) => point.x === b.wing[i].x && point.y === b.wing[i].y)
}

function isCurrent(entry: StoredEntry, rescored: Rescored): boolean {
  return (
    entry.distance === rescored.distance &&
    entry.simulationVersion === rescored.simulationVersion &&
    sameSilhouette(entry.silhouette, rescored.silhouette)
  )
}

/** How many times one entry is read again after a player writes to it mid-rescore. */
const MAX_ATTEMPTS = 5

export function createRescore(store: EntriesStore) {
  /**
   * Brings one Entry onto the pinned physics. A Player who writes to it after
   * it was read (a new Best or a rename) fails the write, so it is read again
   * and flown again; an Entry that has gone meanwhile needs nothing.
   */
  async function rescoreEntry(read: StoredEntry): Promise<void> {
    let entry: StoredEntry | undefined = read
    for (let attempt = 0; entry && attempt < MAX_ATTEMPTS; attempt++) {
      const rescored = reflown(entry)
      if (isCurrent(entry, rescored) || (await store.rewriteRescored(entry, rescored))) return
      entry = await store.getEntry(entry.playerId)
    }
    if (entry) throw new Error(`Could not rescore the entry of player ${entry.playerId}: it kept changing`)
  }

  async function rescoreAll(): Promise<void> {
    for await (const page of store.allEntries()) {
      for (const entry of page) await rescoreEntry(entry)
    }
  }

  return { rescoreEntry, rescoreAll }
}

const production = createRescore(
  createDynamoEntriesStore({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
    tableName: process.env.TABLE_NAME ?? '',
  }),
)

export const handler = production.rescoreAll

/** The submit handler's way in until it moves onto the entries store. Rescore never reads the Entry ID. */
export const rescoreEntry = (read: LegacyStoredEntry): Promise<void> => production.rescoreEntry(read as StoredEntry)
