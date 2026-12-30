import { randomUUID } from "node:crypto";

import type { EntriesStore, SliceStart, StoredEntry } from "./paper-plane-entries";
import { BOARD } from "./paper-plane-entries";

/** Furthest first, ties in reverse Player ID order, as a descending query of the by-distance index returns them. */
const furthestFirst = (a: SliceStart, b: SliceStart): number => {
  return (
    b.distance - a.distance || (a.playerId < b.playerId ? 1 : a.playerId > b.playerId ? -1 : 0)
  );
};

export interface InMemoryEntriesStore extends EntriesStore {
  readonly entries: ReadonlyMap<string, StoredEntry>;
}

export interface InMemoryEntriesConfig {
  entries?: readonly StoredEntry[];
  newEntryId?: () => string;
  /** How many Entries each `allEntries` page holds. */
  pageSize?: number;
}

/** The entries store for tests: Entries in a map, with the same write conditions as DynamoDB. */
export const createInMemoryEntriesStore = ({
  entries: seed = [],
  newEntryId = randomUUID,
  pageSize = 100,
}: InMemoryEntriesConfig = {}): InMemoryEntriesStore => {
  const entries = new Map(seed.map((entry) => [entry.playerId, structuredClone(entry)]));

  return {
    entries,

    async putIfBest({ now, ...best }) {
      const stored = entries.get(best.playerId);
      if (stored && stored.distance >= best.distance) return false;
      entries.set(
        best.playerId,
        structuredClone({
          ...best,
          board: BOARD,
          entryId: stored?.entryId ?? newEntryId(),
          createdAt: stored?.createdAt ?? now,
          updatedAt: now,
        }),
      );
      return true;
    },

    async getEntry(playerId) {
      const stored = entries.get(playerId);
      return stored && structuredClone(stored);
    },

    async rankOf(distance) {
      return [...entries.values()].filter((entry) => entry.distance > distance).length + 1;
    },

    async leaderboardSlice(limit, after) {
      return [...entries.values()]
        .sort(furthestFirst)
        .filter((entry) => !after || furthestFirst(entry, after) > 0)
        .slice(0, limit)
        .map(({ playerId, entryId, distance, displayName, silhouette }) => ({
          playerId,
          entryId,
          distance,
          displayName,
          silhouette: structuredClone(silhouette),
        }));
    },

    async playerIdOfEntry(entryId) {
      return [...entries.values()].find((entry) => entry.entryId === entryId)?.playerId;
    },

    async *allEntries() {
      const all = [...entries.values()].sort((a, b) => (a.playerId < b.playerId ? -1 : 1));
      for (let start = 0; start < all.length; start += pageSize) {
        yield structuredClone(all.slice(start, start + pageSize));
      }
    },

    async rename(playerId, displayName, now) {
      const stored = entries.get(playerId);
      if (!stored) return false;
      Object.assign(stored, { displayName, updatedAt: now });
      return true;
    },

    async deleteEntry(playerId) {
      const stored = entries.get(playerId);
      entries.delete(playerId);
      return stored && structuredClone(stored);
    },

    async rewriteRescored(seen, { distance, silhouette, simulationVersion }) {
      const stored = entries.get(seen.playerId);
      if (!stored || stored.updatedAt !== seen.updatedAt) return false;
      Object.assign(stored, structuredClone({ distance, silhouette, simulationVersion }));
      return true;
    },
  };
};
