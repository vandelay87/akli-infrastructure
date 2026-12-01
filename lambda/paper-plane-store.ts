import { createHash } from 'node:crypto'
import type { Design, Silhouette, Throw } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'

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
        'entryId = :entryId, createdAt = if_not_exists(createdAt, :now), updatedAt = :now',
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
        ':entryId': entryIdOf(best.playerId),
      },
    }))
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

export async function getEntry(playerId: string): Promise<StoredEntry | undefined> {
  const result = await client.send(new GetCommand({ TableName: TABLE_NAME, Key: { playerId } }))
  return result.Item as StoredEntry | undefined
}

/**
 * Sets a player's display name. Returns false when the player has no entry.
 */
export async function renameEntry(playerId: string, displayName: string, now: string): Promise<boolean> {
  try {
    await client.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { playerId },
      // Setting the entry ID here too gives it to entries stored before it existed.
      UpdateExpression: 'SET displayName = :displayName, entryId = :entryId, updatedAt = :now',
      ConditionExpression: 'attribute_exists(playerId)',
      ExpressionAttributeValues: { ':displayName': displayName, ':entryId': entryIdOf(playerId), ':now': now },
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
 * The public ID of a player's entry. Player IDs authorise submit and rename,
 * so read endpoints name entries by this one-way hash instead.
 */
export function entryIdOf(playerId: string): string {
  return createHash('sha256').update(playerId).digest('hex').slice(0, 32)
}

/** An entry as the by-distance index holds it: keys and public fields only. */
export interface BoardRow {
  playerId: string
  distance: number
  displayName: string
  silhouette: Silhouette
}

/** Where a board page resumes: just after this player's entry at this distance. */
export interface BoardPosition {
  playerId: string
  distance: number
}

/** Up to `limit` entries, furthest first, starting just after `after` if given. */
export async function boardPage(limit: number, after?: BoardPosition): Promise<BoardRow[]> {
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
