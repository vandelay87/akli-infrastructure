import type { Design, Silhouette, Throw } from '@akli-dev/paper-plane'

/** An Entry as stored. The design and throw never leave the server. */
export interface StoredEntry {
  playerId: string
  /** The public ID that read endpoints name the Entry by, since the Player ID authorises submit and rename. */
  entryId: string
  board: string
  displayName: string
  design: Design
  throw: Throw
  distance: number
  silhouette: Silhouette
  simulationVersion: number
  createdAt: string
  updatedAt: string
}

export interface NewBest {
  playerId: string
  displayName: string
  design: Design
  throw: Throw
  distance: number
  silhouette: Silhouette
  simulationVersion: number
  now: string
}

/** One Leaderboard row: public fields, plus the Player ID for paging. */
export interface BoardRow {
  playerId: string
  entryId: string
  distance: number
  displayName: string
  silhouette: Silhouette
}

/** Where a Leaderboard page starts: just after this Player's Entry at this distance. */
export interface PageStart {
  playerId: string
  distance: number
}

/** What flying an Entry again under the pinned physics gives it. */
export interface Rescored {
  distance: number
  silhouette: Silhouette
  simulationVersion: number
}

export interface EntriesStore {
  /** Writes the Entry only if the Player has none yet or this throw went further. A new Entry gets an Entry ID. */
  putIfBest(best: NewBest): Promise<boolean>
  getEntry(playerId: string): Promise<StoredEntry | undefined>
  /** 1 plus the number of Entries strictly further than `distance`, so ties share a Rank. */
  rankOf(distance: number): Promise<number>
  /** Up to `limit` Entries, furthest first, starting just after `after` if given. */
  boardPage(limit: number, after?: PageStart): Promise<BoardRow[]>
  playerIdOfEntry(entryId: string): Promise<string | undefined>
  /** Every Entry, a page at a time. */
  allEntries(): AsyncIterable<StoredEntry[]>
  /** Sets an Entry's display name and update time. Returns false when the Player has no Entry. */
  rename(playerId: string, displayName: string, now: string): Promise<boolean>
  /** Rewrites a rescored Entry only if it hasn't changed since `seen` was read. Returns whether it was written. */
  rewriteRescored(seen: StoredEntry, rescored: Rescored): Promise<boolean>
}

/** Every Entry shares this `board` value, so the by-distance index holds the whole Leaderboard in one partition. */
export const BOARD = 'all'
