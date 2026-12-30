import { randomUUID } from "node:crypto";

import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from "@aws-sdk/lib-dynamodb";

import type { LeaderboardRow, EntriesStore, StoredEntry } from "./paper-plane-entries";
import { BOARD } from "./paper-plane-entries";

export interface TableIndex {
  readonly name: string;
  readonly hashKey: string;
  readonly rangeKey?: string;
  readonly projection: "ALL" | "KEYS_ONLY" | "INCLUDE";
  readonly nonKeyAttributes?: readonly string[];
}

/** The `paper-plane-entries` table's keys and indexes, as `paper_plane.tf` declares them. */
export const ENTRIES_TABLE_SCHEMA = {
  hashKey: "playerId",
  attributes: { playerId: "S", board: "S", distance: "N", entryId: "S" },
  indexes: {
    distance: {
      name: "by-distance",
      hashKey: "board",
      rangeKey: "distance",
      projection: "INCLUDE",
      nonKeyAttributes: ["displayName", "silhouette"],
    },
    entry: { name: "by-entry", hashKey: "entryId", projection: "KEYS_ONLY" },
  },
} as const satisfies {
  hashKey: string;
  attributes: Record<string, "S" | "N">;
  indexes: Record<string, TableIndex>;
};

const { indexes } = ENTRIES_TABLE_SCHEMA;

export interface DynamoEntriesConfig {
  client: DynamoDBDocumentClient;
  tableName: string;
  newEntryId?: () => string;
  /** The most Entries each `allEntries` page holds; DynamoDB's 1 MB page when unset. */
  pageSize?: number;
}

const unlessConditionFails = async (write: Promise<unknown>): Promise<boolean> => {
  try {
    await write;
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  }
};

export const createDynamoEntriesStore = ({
  client,
  tableName,
  newEntryId = randomUUID,
  pageSize,
}: DynamoEntriesConfig): EntriesStore => {
  /**
   * The by-distance index cannot project Entry IDs without being rebuilt, so
   * they come from the table. A Player whose Entry has gone is left out.
   */
  const entryIdsOf = async (playerIds: string[]): Promise<Map<string, string>> => {
    const ids = new Map<string, string>();
    let keys = playerIds.map((playerId) => ({ playerId }));
    while (keys.length > 0) {
      const result = await client.send(
        new BatchGetCommand({
          RequestItems: { [tableName]: { Keys: keys, ProjectionExpression: "playerId, entryId" } },
        }),
      );
      for (const item of result.Responses?.[tableName] ?? []) {
        ids.set(item.playerId as string, item.entryId as string);
      }
      keys = (result.UnprocessedKeys?.[tableName]?.Keys ?? []) as { playerId: string }[];
    }
    return ids;
  };

  return {
    putIfBest(best) {
      return unlessConditionFails(
        client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { playerId: best.playerId },
            UpdateExpression:
              "SET #board = :board, displayName = :displayName, design = :design, #throw = :throw, " +
              "#distance = :distance, silhouette = :silhouette, simulationVersion = :simulationVersion, " +
              "entryId = if_not_exists(entryId, :entryId), createdAt = if_not_exists(createdAt, :now), updatedAt = :now",
            ConditionExpression: "attribute_not_exists(playerId) OR #distance < :distance",
            ExpressionAttributeNames: {
              "#board": "board",
              "#throw": "throw",
              "#distance": "distance",
            },
            ExpressionAttributeValues: {
              ":board": BOARD,
              ":displayName": best.displayName,
              ":design": best.design,
              ":throw": best.throw,
              ":distance": best.distance,
              ":silhouette": best.silhouette,
              ":simulationVersion": best.simulationVersion,
              ":now": best.now,
              ":entryId": newEntryId(),
            },
          }),
        ),
      );
    },

    async getEntry(playerId) {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: { playerId } }));
      return result.Item as StoredEntry | undefined;
    },

    async rankOf(distance) {
      let further = 0;
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await client.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: indexes.distance.name,
            KeyConditionExpression: "#board = :board AND #distance > :distance",
            ExpressionAttributeNames: { "#board": "board", "#distance": "distance" },
            ExpressionAttributeValues: { ":board": BOARD, ":distance": distance },
            Select: "COUNT",
            ExclusiveStartKey: startKey,
          }),
        );
        further += page.Count ?? 0;
        startKey = page.LastEvaluatedKey;
      } while (startKey);
      return further + 1;
    },

    async leaderboardSlice(limit, after) {
      const slice: LeaderboardRow[] = [];
      let startKey: Record<string, unknown> | undefined = after && {
        board: BOARD,
        distance: after.distance,
        playerId: after.playerId,
      };
      while (slice.length < limit) {
        const result = await client.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: indexes.distance.name,
            KeyConditionExpression: "#board = :board",
            ExpressionAttributeNames: { "#board": "board" },
            ExpressionAttributeValues: { ":board": BOARD },
            ScanIndexForward: false,
            Limit: limit - slice.length,
            ExclusiveStartKey: startKey,
          }),
        );
        const rows = (result.Items ?? []) as Omit<LeaderboardRow, "entryId">[];
        const entryIds = await entryIdsOf(rows.map((row) => row.playerId));
        for (const { playerId, distance, displayName, silhouette } of rows) {
          const entryId = entryIds.get(playerId);
          if (entryId) slice.push({ playerId, entryId, distance, displayName, silhouette });
        }
        startKey = result.LastEvaluatedKey;
        if (!startKey) break;
      }
      return slice;
    },

    async playerIdOfEntry(entryId) {
      const result = await client.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: indexes.entry.name,
          KeyConditionExpression: "entryId = :entryId",
          ExpressionAttributeValues: { ":entryId": entryId },
          Limit: 1,
        }),
      );
      return result.Items?.[0]?.playerId as string | undefined;
    },

    async *allEntries() {
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await client.send(
          new ScanCommand({ TableName: tableName, Limit: pageSize, ExclusiveStartKey: startKey }),
        );
        yield (page.Items ?? []) as StoredEntry[];
        startKey = page.LastEvaluatedKey;
      } while (startKey);
    },

    rename(playerId, displayName, now) {
      return unlessConditionFails(
        client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { playerId },
            UpdateExpression: "SET displayName = :displayName, updatedAt = :now",
            ConditionExpression: "attribute_exists(playerId)",
            ExpressionAttributeValues: { ":displayName": displayName, ":now": now },
          }),
        ),
      );
    },

    async deleteEntry(playerId) {
      const result = await client.send(
        new DeleteCommand({ TableName: tableName, Key: { playerId }, ReturnValues: "ALL_OLD" }),
      );
      return result.Attributes as StoredEntry | undefined;
    },

    rewriteRescored(seen, rescored) {
      return unlessConditionFails(
        client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { playerId: seen.playerId },
            UpdateExpression:
              "SET #distance = :distance, silhouette = :silhouette, simulationVersion = :simulationVersion",
            ConditionExpression: "updatedAt = :updatedAt",
            ExpressionAttributeNames: { "#distance": "distance" },
            ExpressionAttributeValues: {
              ":distance": rescored.distance,
              ":silhouette": rescored.silhouette,
              ":simulationVersion": rescored.simulationVersion,
              ":updatedAt": seen.updatedAt,
            },
          }),
        ),
      );
    },
  };
};
