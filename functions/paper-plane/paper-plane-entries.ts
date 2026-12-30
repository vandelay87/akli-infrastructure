import type { Design, Silhouette, Throw } from "@akli-dev/paper-plane";

/** An Entry as stored. The design and throw never leave the server. */
export interface StoredEntry {
  playerId: string;
  /** The public ID that read endpoints name the Entry by. */
  entryId: string;
  board: string;
  displayName: string;
  design: Design;
  throw: Throw;
  distance: number;
  silhouette: Silhouette;
  simulationVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface NewBest {
  playerId: string;
  displayName: string;
  design: Design;
  throw: Throw;
  distance: number;
  silhouette: Silhouette;
  simulationVersion: number;
  now: string;
}

/** One Leaderboard row: public fields, plus the Player ID for paging. */
export interface LeaderboardRow {
  playerId: string;
  entryId: string;
  distance: number;
  displayName: string;
  silhouette: Silhouette;
}

/** Where a Leaderboard slice starts: just after this Player's Entry at this distance. */
export interface SliceStart {
  playerId: string;
  distance: number;
}

/** What flying an Entry again under the pinned physics gives it. */
export interface Rescored {
  distance: number;
  silhouette: Silhouette;
  simulationVersion: number;
}

export interface EntriesStore {
  /** Writes the Entry only if the Player has none yet or this throw went further. A new Entry gets an Entry ID. */
  putIfBest(best: NewBest): Promise<boolean>;
  getEntry(playerId: string): Promise<StoredEntry | undefined>;
  /** 1 plus the number of Entries strictly further than `distance`, so ties share a Rank. */
  rankOf(distance: number): Promise<number>;
  /** Up to `limit` Entries, furthest first, starting just after `after` if given. */
  leaderboardSlice(limit: number, after?: SliceStart): Promise<LeaderboardRow[]>;
  playerIdOfEntry(entryId: string): Promise<string | undefined>;
  /** Every Entry, a page at a time. */
  allEntries(): AsyncIterable<StoredEntry[]>;
  /** Sets an Entry's display name and update time. Returns false when the Player has no Entry. */
  rename(playerId: string, displayName: string, now: string): Promise<boolean>;
  /** Removes the Player's Entry and returns it, or returns undefined when there was nothing to delete. */
  deleteEntry(playerId: string): Promise<StoredEntry | undefined>;
  /** Rewrites a rescored Entry only if it hasn't changed since `seen` was read. Returns whether it was written. */
  rewriteRescored(seen: StoredEntry, rescored: Rescored): Promise<boolean>;
}

/** The `board` value every Entry shares: the by-distance index's one partition. */
export const BOARD = "all";
