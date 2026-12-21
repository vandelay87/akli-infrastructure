import type { Design, Throw } from '@akli-dev/paper-plane'
import {
  CALM_CONDITIONS,
  deriveSilhouette,
  isValidThrow,
  SHOULDER_HEIGHT,
  SIMULATION_VERSION,
  simulateFlight,
  validateDesign,
} from '@akli-dev/paper-plane'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import type { EntriesStore, NewBest } from './paper-plane-entries'
import { createDynamoEntriesStore } from './paper-plane-entries-dynamodb'
import { isEntryId, leaderboardPage, publicFields } from './paper-plane-leaderboard'
import { checkDisplayName } from './paper-plane-names'
import type { OriginCheck } from './paper-plane-origin'
import { createOriginCheck } from './paper-plane-origin'
import type { Limit, RateLimiter } from './paper-plane-rate-limiter'
import { createDynamoRateLimiter } from './paper-plane-rate-limiter-dynamodb'
import { createRescore } from './paper-plane-rescore'

const ROUTE_SUBMIT = 'POST /paper-plane/submissions'
const ROUTE_RENAME = 'PUT /paper-plane/players/{playerId}/name'
const ROUTE_PLAYER_ENTRY = 'GET /paper-plane/players/{playerId}'
const ROUTE_LIST = 'GET /paper-plane/entries'
const ROUTE_REPLAY = 'GET /paper-plane/entries/{entryId}/replay'

/** Player IDs are `crypto.randomUUID()` values minted by the browser. */
const PLAYER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function json(statusCode: number, body: unknown, headers: Record<string, string> = {}): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }
}

const invalidRequest = () => json(400, { error: 'invalid-request', message: 'Request body must be a JSON object.' })
const invalidName = ({ reason, message }: { reason: string; message: string }) =>
  json(400, { error: 'invalid-name', reason, message })
const invalidPlayer = () => json(400, { error: 'invalid-player', message: 'Player ID must be a UUID.' })
const noEntry = () => json(404, { error: 'no-entry', message: 'This player has no leaderboard entry yet.' })
const unknownEntry = () => json(404, { error: 'no-entry', message: 'There is no leaderboard entry with this ID.' })
const invalidCursor = () => json(400, { error: 'invalid-cursor', message: 'Start the leaderboard from the top again.' })

/** Writes (submit and rename) one player may make per minute. */
const PLAYER_LIMIT: Limit = { max: 20, windowSeconds: 60 }
/** Writes one IP address may make per minute, looser for players sharing a network. */
const IP_LIMIT: Limit = { max: 60, windowSeconds: 60 }

const rateLimited = (retryAfterSeconds: number) =>
  json(429, { error: 'rate-limited', message: 'Too many requests. Wait a minute and try again.' }, {
    'Retry-After': String(retryAfterSeconds),
  })

const invalidDesign = (reasons: unknown[]) =>
  json(400, { error: 'invalid-design', message: 'This plane cannot be flown.', reasons })

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function isPlayerId(value: unknown): value is string {
  return typeof value === 'string' && PLAYER_ID.test(value)
}

/**
 * A throw on the grid the game produces (0.5° angles, whole-percent power,
 * whole-centimetre release height), keeping only a throw's fields.
 */
function asThrow(value: unknown): Throw | undefined {
  if (!isValidThrow(value)) return undefined
  const { angle, power, releaseHeight } = value
  return { angle, power, releaseHeight }
}

export interface PaperPlaneHandlerDeps {
  entries: EntriesStore
  limiter: RateLimiter
  isFromCloudFront: OriginCheck
  clock: () => Date
}

export function createPaperPlaneHandler({ entries, limiter, isFromCloudFront, clock }: PaperPlaneHandlerDeps) {
  const { rescoreEntry } = createRescore(entries)

  /**
   * The viewer's IP address. Through api.akli.dev, CloudFront connects to the
   * API itself and passes the viewer on as `CloudFront-Viewer-Address`
   * (`ip:port`; an IPv6 address may or may not be bracketed). It is only
   * trusted on a request that proves it came through CloudFront; any other
   * request is limited by its connecting address.
   */
  async function clientIp(event: APIGatewayProxyEventV2): Promise<string> {
    const viewer = event.headers?.['cloudfront-viewer-address']
    if (!viewer || !(await isFromCloudFront(event.headers, clock().getTime()))) return event.requestContext.http.sourceIp
    return viewer.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1')
  }

  /** Counts a write against `key`, or returns the 429 to send if it is over `limit`. */
  async function limit(key: string, max: Limit): Promise<APIGatewayProxyStructuredResultV2 | undefined> {
    const allowance = await limiter.take(key, max, clock().getTime())
    return allowance.allowed ? undefined : rateLimited(allowance.retryAfterSeconds)
  }

  const limitIp = async (event: APIGatewayProxyEventV2) => limit(`ip#${await clientIp(event)}`, IP_LIMIT)
  const limitPlayer = (playerId: string) => limit(`player#${playerId}`, PLAYER_LIMIT)

  async function submit(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const ipLimited = await limitIp(event)
    if (ipLimited) return ipLimited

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

    const playerLimited = await limitPlayer(playerId)
    if (playerLimited) return playerLimited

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
        message:
          'Throws need an angle from -30° to 60° in 0.5° steps, a power from 0 to 100 in 1% steps ' +
          'and a release height from 50 to 220 cm in whole centimetres.',
      })
    }

    const name = checkDisplayName(body.displayName)
    if (!name.valid) return invalidName(name)

    // The distance is always the server's own: anything the client claims is ignored.
    const { distance } = simulateFlight(design, thrown, CALM_CONDITIONS)

    const best: NewBest = {
      playerId,
      displayName: name.name,
      design,
      throw: thrown,
      distance,
      silhouette: deriveSilhouette(design),
      simulationVersion: SIMULATION_VERSION,
      now: clock().toISOString(),
    }
    let newBest = await entries.putIfBest(best)

    // Mid-deploy, before the rescore reaches it, the stored best may still
    // carry a distance from older physics. Judge against today's distance.
    if (!newBest) {
      const stored = await entries.getEntry(playerId)
      if (stored && stored.simulationVersion < SIMULATION_VERSION) {
        await rescoreEntry(stored)
        newBest = await entries.putIfBest(best)
      }
    }

    const bestDistance = newBest ? distance : (await entries.getEntry(playerId))?.distance ?? distance
    const rank = await entries.rankOf(bestDistance)

    return json(200, { distance, newBest, rank })
  }

  async function rename(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const ipLimited = await limitIp(event)
    if (ipLimited) return ipLimited

    const playerId = event.pathParameters?.playerId
    if (!isPlayerId(playerId)) return invalidPlayer()

    const playerLimited = await limitPlayer(playerId)
    if (playerLimited) return playerLimited

    const body = parseBody(event)
    if (!body) return invalidRequest()

    const name = checkDisplayName(body.displayName)
    if (!name.valid) return invalidName(name)

    const renamed = await entries.rename(playerId, name.name, clock().toISOString())
    if (!renamed) return noEntry()
    return json(200, { displayName: name.name })
  }

  async function playerEntry(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const playerId = event.pathParameters?.playerId
    if (!isPlayerId(playerId)) return invalidPlayer()

    const entry = await entries.getEntry(playerId)
    if (!entry) return noEntry()

    return json(200, {
      entryId: entry.entryId,
      rank: await entries.rankOf(entry.distance),
      ...publicFields(entry),
    })
  }

  async function list(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const page = await leaderboardPage(entries, event.queryStringParameters?.cursor)
    return page ? json(200, page) : invalidCursor()
  }

  /**
   * Flies the entry's stored design and throw again. The simulation is
   * deterministic, and rescoring keeps stored distances on the current
   * version, so this is the flight that earned the distance.
   */
  async function replay(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const entryId = event.pathParameters?.entryId
    if (!isEntryId(entryId)) return unknownEntry()

    const playerId = await entries.playerIdOfEntry(entryId)
    const entry = playerId === undefined ? undefined : await entries.getEntry(playerId)
    if (!entry) return unknownEntry()

    const { path } = simulateFlight(entry.design, entry.throw, CALM_CONDITIONS)

    return json(200, { entryId, ...publicFields(entry), flightPath: path })
  }

  return async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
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
}

const dynamo = new DynamoDBClient({})

export const handler = createPaperPlaneHandler({
  entries: createDynamoEntriesStore({
    client: DynamoDBDocumentClient.from(dynamo),
    tableName: process.env.TABLE_NAME ?? '',
    shoulderHeight: SHOULDER_HEIGHT,
  }),
  limiter: createDynamoRateLimiter({
    client: dynamo,
    tableName: process.env.RATE_LIMIT_TABLE_NAME ?? '',
  }),
  isFromCloudFront: createOriginCheck({
    client: new SecretsManagerClient({}),
    secretArn: process.env.ORIGIN_SECRET_ARN ?? '',
  }),
  clock: () => new Date(),
})
