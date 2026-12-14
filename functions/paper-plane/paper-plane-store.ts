import { randomUUID } from 'node:crypto'
import type { Design, Silhouette, Throw } from '@akli-dev/paper-plane'
import { SHOULDER_HEIGHT } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'

/**
 * Leaderboard entries: one per player, keyed by player ID. Every entry
 * carries the same `board` value so the `by-distance` index holds the whole
 * board in one partition, sorted by distance, for top-N, paging and rank.
 */

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}))
const TABLE_NAME = process.env.TABLE_NAME ?? ''

const BOARD = 'all'
const DISTANCE_INDEX = 'by-distance'
const ENTRY_INDEX = 'by-entry'

/** An entry as stored. The design and throw never leave the server. */
export interface StoredEntry {
  playerId: string
  /**
   * The public ID that read endpoints name the entry by, since the player ID
   * authorises submit and rename. Random, and absent on entries stored
   * before entry IDs existed until one is assigned.
   */
  entryId?: string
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

/**
 * Writes the entry only if the player has none yet or this distance beats
 * the stored one. Returns whether it was written.
 */
export async function putIfBest(best: NewBest): Promise<boolean> {
  try {
    await client.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { playerId: best.playerId },
      UpdateExpression:
        'SET #board = :board, displayName = :displayName, design = :design, #throw = :throw, ' +
        '#distance = :distance, silhouette = :silhouette, simulationVersion = :simulationVersion, ' +
        'entryId = if_not_exists(entryId, :entryId), createdAt = if_not_exists(createdAt, :now), updatedAt = :now',
      ConditionExpression: 'attribute_not_exists(playerId) OR #distance < :distance',
      ExpressionAttributeNames: { '#board': 'board', '#throw': 'throw', '#distance': 'distance' },
      ExpressionAttributeValues: {
        ':board': BOARD,
        ':displayName': best.displayName,
        ':design': best.design,
        ':throw': best.throw,
        ':distance': best.distance,
        ':silhouette': best.silhouette,
        ':simulationVersion': best.simulationVersion,
        ':now': best.now,
        ':entryId': randomUUID(),
      },
    }))
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

/**
 * The player's entry. A throw stored before release heights existed reads as
 * thrown from the shoulder.
 */
export async function getEntry(playerId: string): Promise<StoredEntry | undefined> {
  const result = await client.send(new GetCommand({ TableName: TABLE_NAME, Key: { playerId } }))
  const item = result.Item as StoredEntry | undefined
  return item && withReleaseHeight(item)
}

function withReleaseHeight(item: StoredEntry): StoredEntry {
  if (!item.throw) return item
  return { ...item, throw: { ...item.throw, releaseHeight: item.throw.releaseHeight ?? SHOULDER_HEIGHT } }
}

/**
 * Sets a player's display name. Returns false when the player has no entry.
 */
export async function renameEntry(playerId: string, displayName: string, now: string): Promise<boolean> {
  try {
    await client.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { playerId },
      UpdateExpression: 'SET displayName = :displayName, updatedAt = :now',
      ConditionExpression: 'attribute_exists(playerId)',
      ExpressionAttributeValues: { ':displayName': displayName, ':now': now },
    }))
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

/** 1 plus the number of entries strictly further than `distance`; ties share a rank. */
export async function rankOf(distance: number): Promise<number> {
  let further = 0
  let startKey: Record<string, unknown> | undefined
  do {
    const page = await client.send(new QueryCommand({
      TableName: TABLE_NAME,
      IndexName: DISTANCE_INDEX,
      KeyConditionExpression: '#board = :board AND #distance > :distance',
      ExpressionAttributeNames: { '#board': 'board', '#distance': 'distance' },
      ExpressionAttributeValues: { ':board': BOARD, ':distance': distance },
      Select: 'COUNT',
      ExclusiveStartKey: startKey,
    }))
    further += page.Count ?? 0
    startKey = page.LastEvaluatedKey
  } while (startKey)
  return further + 1
}

/**
 * Gives an entry stored before entry IDs existed a random one, keeping any
 * it already has. Returns the entry's ID, or undefined when it has no entry.
 */
async function assignEntryId(playerId: string): Promise<string | undefined> {
  try {
    const result = await client.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { playerId },
      UpdateExpression: 'SET entryId = if_not_exists(entryId, :entryId)',
      ConditionExpression: 'attribute_exists(playerId)',
      ExpressionAttributeValues: { ':entryId': randomUUID() },
      ReturnValues: 'UPDATED_NEW',
    }))
    return result.Attributes?.entryId as string | undefined
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return undefined
    throw error
  }
}

/** A stored entry's public ID, assigning one if it predates entry IDs. */
export async function entryIdOf(entry: StoredEntry): Promise<string | undefined> {
  return entry.entryId ?? assignEntryId(entry.playerId)
}

/**
 * The public IDs of these players' entries, assigning any that predate entry
 * IDs. A player whose entry has gone is left out.
 */
export async function entryIdsOf(playerIds: string[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  let keys = playerIds.map((playerId) => ({ playerId }))
  while (keys.length > 0) {
    const result = await client.send(new BatchGetCommand({
      RequestItems: { [TABLE_NAME]: { Keys: keys, ProjectionExpression: 'playerId, entryId' } },
    }))
    for (const item of result.Responses?.[TABLE_NAME] ?? []) {
      if (item.entryId) ids.set(item.playerId as string, item.entryId as string)
    }
    keys = (result.UnprocessedKeys?.[TABLE_NAME]?.Keys ?? []) as { playerId: string }[]
  }
  for (const playerId of playerIds) {
    if (ids.has(playerId)) continue
    const entryId = await assignEntryId(playerId)
    if (entryId) ids.set(playerId, entryId)
  }
  return ids
}

/** An entry as the by-distance index holds it: keys and public fields only. */
export interface BoardRow {
  playerId: string
  distance: number
  displayName: string
  silhouette: Silhouette
}

/** Where a board page starts: just after this player's entry at this distance. */
export interface PageStart {
  playerId: string
  distance: number
}

/** Up to `limit` entries, furthest first, starting just after `after` if given. */
export async function boardPage(limit: number, after?: PageStart): Promise<BoardRow[]> {
  const result = await client.send(new QueryCommand({
    TableName: TABLE_NAME,
    IndexName: DISTANCE_INDEX,
    KeyConditionExpression: '#board = :board',
    ExpressionAttributeNames: { '#board': 'board' },
    ExpressionAttributeValues: { ':board': BOARD },
    ScanIndexForward: false,
    Limit: limit,
    ExclusiveStartKey: after && { board: BOARD, distance: after.distance, playerId: after.playerId },
  }))
  return (result.Items ?? []) as BoardRow[]
}

/** The player behind a public entry ID, or undefined when no entry has it. */
export async function playerIdOfEntry(entryId: string): Promise<string | undefined> {
  const result = await client.send(new QueryCommand({
    TableName: TABLE_NAME,
    IndexName: ENTRY_INDEX,
    KeyConditionExpression: 'entryId = :entryId',
    ExpressionAttributeValues: { ':entryId': entryId },
    Limit: 1,
  }))
  return result.Items?.[0]?.playerId as string | undefined
}

/** Every stored entry, a page at a time, each one's `throw` read as in `getEntry`. */
export async function* allEntries(): AsyncGenerator<StoredEntry[]> {
  let startKey: Record<string, unknown> | undefined
  do {
    const page = await client.send(new ScanCommand({ TableName: TABLE_NAME, ExclusiveStartKey: startKey }))
    yield ((page.Items ?? []) as StoredEntry[]).map(withReleaseHeight)
    startKey = page.LastEvaluatedKey
  } while (startKey)
}

/** What flying an entry again under the pinned physics gives it. */
export interface Rescored {
  distance: number
  silhouette: Silhouette
  simulationVersion: number
}

/**
 * Rewrites an entry's distance, silhouette and simulation version, but only
 * if the player has not written to it since `seen` was read. Returns whether
 * it was written.
 */
export async function rewriteRescored(seen: StoredEntry, rescored: Rescored): Promise<boolean> {
  try {
    await client.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { playerId: seen.playerId },
      UpdateExpression: 'SET #distance = :distance, silhouette = :silhouette, simulationVersion = :simulationVersion',
      ConditionExpression: 'updatedAt = :updatedAt',
      ExpressionAttributeNames: { '#distance': 'distance' },
      ExpressionAttributeValues: {
        ':distance': rescored.distance,
        ':silhouette': rescored.silhouette,
        ':simulationVersion': rescored.simulationVersion,
        ':updatedAt': seen.updatedAt,
      },
    }))
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}
