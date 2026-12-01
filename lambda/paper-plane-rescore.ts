import { CALM_CONDITIONS, deriveSilhouette, SIMULATION_VERSION, simulateFlight } from '@akli-dev/paper-plane'
import type { Silhouette } from '@akli-dev/paper-plane'
import type { Score, StoredEntry } from './paper-plane-store'
import { allEntries, getEntry, rescoreEntry } from './paper-plane-store'

/**
 * Re-flies every stored entry under the pinned physics and rewrites its
 * score. A CDK Trigger runs it during `cdk deploy` whenever the pinned
 * `@akli-dev/paper-plane` version changes. Entries already scored under
 * these physics are left alone, so running it again changes nothing.
 */

function scoreOf(entry: StoredEntry): Score {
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

function isScored(entry: StoredEntry, score: Score): boolean {
  return (
    entry.distance === score.distance &&
    entry.simulationVersion === score.simulationVersion &&
    sameSilhouette(entry.silhouette, score.silhouette)
  )
}

/** How many times one entry is re-read after a player writes to it mid-rescore. */
const MAX_ATTEMPTS = 5

/**
 * Brings one entry onto the pinned physics. A player who writes to it after
 * it was read (a new best or a rename) fails the write, so it is read again
 * and re-flown; an entry that has gone meanwhile needs nothing.
 */
async function rescore(scanned: StoredEntry): Promise<void> {
  let entry: StoredEntry | undefined = scanned
  for (let attempt = 0; entry && attempt < MAX_ATTEMPTS; attempt++) {
    const score = scoreOf(entry)
    if (isScored(entry, score) || (await rescoreEntry(entry, score))) return
    entry = await getEntry(entry.playerId)
  }
  if (entry) throw new Error(`Could not rescore entry for player ${entry.playerId}: it kept changing`)
}

export const handler = async (): Promise<void> => {
  for await (const page of allEntries()) {
    for (const entry of page) await rescore(entry)
  }
}
