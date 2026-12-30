import type { Silhouette } from "@akli-dev/paper-plane";
import {
  CALM_CONDITIONS,
  deriveSilhouette,
  SIMULATION_VERSION,
  simulateFlight,
} from "@akli-dev/paper-plane";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import type { EntriesStore, Rescored, StoredEntry } from "./paper-plane-entries";
import { createDynamoEntriesStore } from "./paper-plane-entries-dynamodb";

/**
 * Rescoring: flying entries again under the pinned physics. `terraform apply`
 * runs `handler` whenever the pinned `@akli-dev/paper-plane` version or this
 * function's code changes (see the README, "Paper Plane releases"). Entries already
 * flown under the pinned physics are left alone, so running it again changes
 * nothing.
 */

const reflown = (entry: StoredEntry): Rescored => {
  return {
    distance: simulateFlight(entry.design, entry.throw, CALM_CONDITIONS).distance,
    silhouette: deriveSilhouette(entry.design),
    simulationVersion: SIMULATION_VERSION,
  };
};

/** Point by point, since DynamoDB does not keep a map's key order. */
const sameSilhouette = (a: Silhouette | undefined, b: Silhouette): boolean => {
  return (
    a?.wing?.length === b.wing.length &&
    a.wing.every((point, i) => point.x === b.wing[i].x && point.y === b.wing[i].y)
  );
};

const isCurrent = (entry: StoredEntry, rescored: Rescored): boolean => {
  return (
    entry.distance === rescored.distance &&
    entry.simulationVersion === rescored.simulationVersion &&
    sameSilhouette(entry.silhouette, rescored.silhouette)
  );
};

/** How many times one Entry is read again after a Player writes to it mid-Rescore. */
const MAX_ATTEMPTS = 5;

export const createRescore = (store: EntriesStore) => {
  /**
   * Brings one Entry onto the pinned physics. A Player who writes to it after
   * it was read (a new Best or a rename) fails the write, so it is read again
   * and flown again; an Entry that has gone meanwhile needs nothing.
   */
  const rescoreEntry = async (read: StoredEntry): Promise<void> => {
    let entry: StoredEntry | undefined = read;
    for (let attempt = 0; entry && attempt < MAX_ATTEMPTS; attempt++) {
      const rescored = reflown(entry);
      if (isCurrent(entry, rescored) || (await store.rewriteRescored(entry, rescored))) return;
      entry = await store.getEntry(entry.playerId);
    }
    if (entry)
      throw new Error(`Could not rescore the Entry of Player ${entry.playerId}: it kept changing`);
  };

  const rescoreAll = async (): Promise<void> => {
    for await (const page of store.allEntries()) {
      for (const entry of page) await rescoreEntry(entry);
    }
  };

  return { rescoreEntry, rescoreAll };
};

export const handler = createRescore(
  createDynamoEntriesStore({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
    tableName: process.env.TABLE_NAME ?? "",
  }),
).rescoreAll;
