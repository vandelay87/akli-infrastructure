import type { Design, Throw } from '@akli-dev/paper-plane'
import {
  CALM_CONDITIONS,
  deriveSilhouette,
  SIMULATION_VERSION,
  simulateFlight,
  validateDesign,
} from '@akli-dev/paper-plane'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { checkDisplayName } from './paper-plane-names'
import type { BoardRow, PageStart } from './paper-plane-store'
import {
  boardPage,
  entryIdOf,
  entryIdsOf,
  getEntry,
  playerIdOfEntry,
  putIfBest,
  rankOf,
  renameEntry,
} from './paper-plane-store'

const ROUTE_SUBMIT = 'POST /paper-plane/submissions'
const ROUTE_RENAME = 'PUT /paper-plane/players/{playerId}/name'
const ROUTE_PLAYER_ENTRY = 'GET /paper-plane/players/{playerId}'
const ROUTE_LIST = 'GET /paper-plane/entries'
const ROUTE_REPLAY = 'GET /paper-plane/entries/{entryId}/replay'

const PAGE_SIZE = 10

/**
 * Player IDs are `crypto.randomUUID()` values minted by the browser; entry
 * IDs are minted the same way on the server.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const THROW_ANGLE_RANGE = [-30, 60] as const
const THROW_POWER_RANGE = [0, 100] as const

function json(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

const invalidRequest = () => json(400, { error: 'invalid-request', message: 'Request body must be a JSON object.' })
const invalidName = ({ reason, message }: { reason: string; message: string }) =>
  json(400, { error: 'invalid-name', reason, message })
const invalidPlayer = () => json(400, { error: 'invalid-player', message: 'Player ID must be a UUID.' })
const noEntry = () => json(404, { error: 'no-entry', message: 'This player has no leaderboard entry yet.' })
const unknownEntry = () => json(404, { error: 'no-entry', message: 'There is no leaderboard entry with this ID.' })
const invalidCursor = () => json(400, { error: 'invalid-cursor', message: 'Start the leaderboard from the top again.' })

const invalidDesign = (reasons: unknown[]) =>
  json(400, { error: 'invalid-design', message: 'This plane cannot be flown.', reasons })

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWholeIn(value: unknown, [min, max]: readonly [number, number]): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
}

function parseBody(event: APIGatewayProxyEventV2): Record<string, unknown> | undefined {
  if (!event.body) return undefined
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body
    const parsed: unknown = JSON.parse(raw)
    return isObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

const isPlayerId = isUuid
const isEntryId = isUuid

/** The fields any reader may see. The raw design and throw stay on the server. */
function publicFields({ displayName, distance, silhouette }: BoardRow) {
  return { displayName, distance, silhouette }
}

/** A throw on the rounding grid the game produces: 0.5° angles and whole-percent power. */
function asThrow(value: unknown): Throw | undefined {
  if (!isObject(value)) return undefined
  const { angle, power } = value
  if (typeof angle !== 'number' || !isWholeIn(angle * 2, [THROW_ANGLE_RANGE[0] * 2, THROW_ANGLE_RANGE[1] * 2])) {
    return undefined
  }
  if (!isWholeIn(power, THROW_POWER_RANGE)) return undefined
  return { angle, power }
}

async function submit(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const body = parseBody(event)
  if (!body) return invalidRequest()

  if (body.simulationVersion !== SIMULATION_VERSION) {
    return json(409, {
      error: 'version-mismatch',
      message: 'Paper Plane has been updated. Please reload to keep playing.',
    })
  }

  if (!isPlayerId(body.playerId)) return invalidPlayer()
  const playerId = body.playerId

  if (!isObject(body.design)) return invalidDesign([])
  const validation = validateDesign(body.design as Design)
  if (!validation.valid) return invalidDesign(validation.reasons)
  // Keep only the fields a design has, so nothing else the client sent is stored.
  const { wing, noseFolds, elevatorBend, wingtipFold } = body.design as Design
  const design: Design = { wing: wing.map(({ x, y }) => ({ x, y })), noseFolds, elevatorBend, wingtipFold }

  const thrown = asThrow(body.throw)
  if (!thrown) {
    return json(400, {
      error: 'invalid-throw',
      message: 'Throws need an angle from -30° to 60° in 0.5° steps and a power from 0 to 100 in 1% steps.',
    })
  }

  const name = checkDisplayName(body.displayName)
  if (!name.valid) return invalidName(name)

  // The distance is always the server's own: anything the client claims is ignored.
  const { distance } = simulateFlight(design, thrown, CALM_CONDITIONS)

  const newBest = await putIfBest({
    playerId,
    displayName: name.name,
    design,
    throw: thrown,
    distance,
    silhouette: deriveSilhouette(design),
    simulationVersion: SIMULATION_VERSION,
    now: new Date().toISOString(),
  })

  const bestDistance = newBest ? distance : (await getEntry(playerId))?.distance ?? distance
  const rank = await rankOf(bestDistance)

  return json(200, { distance, newBest, rank })
}

async function rename(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const playerId = event.pathParameters?.playerId
  if (!isPlayerId(playerId)) return invalidPlayer()

  const body = parseBody(event)
  if (!body) return invalidRequest()

  const name = checkDisplayName(body.displayName)
  if (!name.valid) return invalidName(name)

  const renamed = await renameEntry(playerId, name.name, new Date().toISOString())
  if (!renamed) return noEntry()
  return json(200, { displayName: name.name })
}

async function playerEntry(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const playerId = event.pathParameters?.playerId
  if (!isPlayerId(playerId)) return invalidPlayer()

  const entry = await getEntry(playerId)
  if (!entry) return noEntry()

  return json(200, {
    entryId: await entryIdOf(entry),
    rank: await rankOf(entry.distance),
    ...publicFields(entry),
  })
}

interface Cursor {
  /** The distance of the last entry on the previous page. */
  d: number
  /** The entry ID of the last entry on the previous page. */
  e: string
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

/**
 * Ranks for a page of rows in distance order. Rank is 1 plus the number of
 * entries strictly further, so ties share a rank. The first distance on the
 * page may have ties on earlier pages, so it and the next distance are
 * counted; every later distance starts within this page and follows from
 * its position.
 */
async function ranksOf(rows: BoardRow[]): Promise<number[]> {
  const ranks: number[] = []
  let anchor: { index: number; rank: number } | undefined
  for (const [index, row] of rows.entries()) {
    if (index > 0 && row.distance === rows[index - 1].distance) {
      ranks.push(ranks[index - 1])
    } else if (index === 0) {
      ranks.push(await rankOf(row.distance))
    } else if (!anchor) {
      anchor = { index, rank: await rankOf(row.distance) }
      ranks.push(anchor.rank)
    } else {
      ranks.push(anchor.rank + index - anchor.index)
    }
  }
  return ranks
}

function decodeCursor(raw: string): Cursor | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString())
    if (!isObject(parsed) || typeof parsed.d !== 'number' || !isEntryId(parsed.e)) return undefined
    return { d: parsed.d, e: parsed.e }
  } catch {
    return undefined
  }
}

/** Where the page a cursor names starts, or undefined when it is malformed or its entry has gone. */
async function pageStartOf(raw: string): Promise<PageStart | undefined> {
  const cursor = decodeCursor(raw)
  if (!cursor) return undefined
  const playerId = await playerIdOfEntry(cursor.e)
  return playerId ? { playerId, distance: cursor.d } : undefined
}

async function list(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const raw = event.queryStringParameters?.cursor
  let after: PageStart | undefined
  if (raw !== undefined) {
    after = await pageStartOf(raw)
    if (!after) return invalidCursor()
  }

  // One extra row says whether another page follows.
  const rows = await boardPage(PAGE_SIZE + 1, after)
  // The by-distance index cannot project entry IDs without being rebuilt,
  // so they come from the table. Rows whose entry went meanwhile drop out.
  const entryIds = await entryIdsOf(rows.slice(0, PAGE_SIZE).map((row) => row.playerId))
  const page = rows.slice(0, PAGE_SIZE).filter((row) => entryIds.has(row.playerId))
  const ranks = await ranksOf(page)
  const last = page[page.length - 1]

  return json(200, {
    entries: page.map((row, index) => ({
      entryId: entryIds.get(row.playerId),
      rank: ranks[index],
      ...publicFields(row),
    })),
    ...(rows.length > PAGE_SIZE && last
      ? { nextCursor: encodeCursor({ d: last.distance, e: entryIds.get(last.playerId) as string }) }
      : {}),
  })
}

/**
 * Flies the entry's stored design and throw again. The simulation is
 * deterministic, and rescoring keeps stored distances on the current
 * version, so this is the flight that earned the distance.
 */
async function replay(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const entryId = event.pathParameters?.entryId
  if (!isEntryId(entryId)) return unknownEntry()

  const playerId = await playerIdOfEntry(entryId)
  const entry = playerId === undefined ? undefined : await getEntry(playerId)
  if (!entry) return unknownEntry()

  const { path } = simulateFlight(entry.design, entry.throw, CALM_CONDITIONS)

  return json(200, { entryId, ...publicFields(entry), flightPath: path })
}

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
  try {
    if (event.routeKey === ROUTE_SUBMIT) return await submit(event)
    if (event.routeKey === ROUTE_RENAME) return await rename(event)
    if (event.routeKey === ROUTE_PLAYER_ENTRY) return await playerEntry(event)
    if (event.routeKey === ROUTE_LIST) return await list(event)
    if (event.routeKey === ROUTE_REPLAY) return await replay(event)
    return json(404, { error: 'not-found' })
  } catch {
    return json(500, { error: 'internal', message: 'Internal server error' })
  }
}
