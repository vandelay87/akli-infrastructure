import { CALM_CONDITIONS, simulateFlight } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException, DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { mockClient } from 'aws-sdk-client-mock'

const ddbMock = mockClient(DynamoDBDocumentClient)
const rateMock = mockClient(DynamoDBClient)
const secretsMock = mockClient(SecretsManagerClient)

process.env.TABLE_NAME = 'test-paper-plane-entries'
process.env.RATE_LIMIT_TABLE_NAME = 'test-paper-plane-rate-limits'
process.env.ORIGIN_SECRET_ARN = 'arn:aws:secretsmanager:eu-west-2:123456789012:secret:paper-plane/origin-verify-AbCdEf'

/** The secret CloudFront sends as the `X-Origin-Verify` origin header. */
const ORIGIN_SECRET = 'cloudfront-origin-secret'

// Import handler after mock setup
import { handler } from '../../lambda/paper-plane-handler'

const PLAYER_ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'
const SERVER_VERSION = 2

// A rectangular half-wing: 100 mm out from the body, 80 mm chord.
const validDesign = {
  wing: [
    { x: 0, y: 100 },
    { x: 100, y: 100 },
    { x: 100, y: 180 },
    { x: 0, y: 180 },
  ],
  noseFolds: 2,
  elevatorBend: 2,
  wingtipFold: 0,
}

const validThrow = { angle: 10, power: 60, releaseHeight: 140 }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The fields an entry keeps private: none may appear in a read response. */
const PRIVATE_FIELDS = ['playerId', 'design', 'noseFolds', 'elevatorBend', 'wingtipFold', 'throw', 'angle', 'power', 'releaseHeight']

function makeEvent(routeKey: string, overrides: Partial<APIGatewayProxyEventV2> = {}): APIGatewayProxyEventV2 {
  const [method, path] = routeKey.split(' ')
  return {
    version: '2.0',
    routeKey,
    rawPath: path,
    rawQueryString: '',
    headers: {},
    requestContext: {
      accountId: '123456789012',
      apiId: 'test-api',
      domainName: 'test.execute-api.eu-west-2.amazonaws.com',
      domainPrefix: 'test',
      http: { method, path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'test' },
      requestId: 'test-request-id',
      routeKey,
      stage: '$default',
      time: '01/Jan/2026:00:00:00 +0000',
      timeEpoch: 0,
    },
    isBase64Encoded: false,
    ...overrides,
  } as APIGatewayProxyEventV2
}

function submitEvent(body: unknown): APIGatewayProxyEventV2 {
  return makeEvent('POST /paper-plane/submissions', {
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function submission(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    playerId: PLAYER_ID,
    displayName: 'Ace Pilot',
    design: validDesign,
    throw: validThrow,
    simulationVersion: SERVER_VERSION,
    ...overrides,
  }
}

function bodyOf(result: APIGatewayProxyStructuredResultV2): Record<string, unknown> {
  return JSON.parse(result.body as string)
}

const ENTRY_ID = '9d3c4b2a-1e5f-4a6b-8c7d-0e1f2a3b4c5d'

/**
 * Serves the mocked client from an in-memory table, the way DynamoDB would:
 * reads, entry ID assignment, rank counts, and the by-distance (furthest
 * first, ties in a fixed order) and by-entry indexes. Index queries return
 * whole items, a superset of what the indexes project, so tests also show
 * the handler never passes private fields on.
 */
function serveTable(items: Record<string, unknown>[]): Map<string, Record<string, unknown>> {
  const table = new Map(items.map((item) => [item.playerId as string, { ...item }]))
  const byDistance = () =>
    [...table.values()].sort(
      (a, b) => (b.distance as number) - (a.distance as number) || String(b.playerId).localeCompare(String(a.playerId)),
    )

  ddbMock.on(QueryCommand).callsFake((input) => {
    const values = input.ExpressionAttributeValues
    if (input.Select === 'COUNT') {
      return { Count: byDistance().filter((item) => (item.distance as number) > values[':distance']).length }
    }
    if (input.IndexName === 'by-entry') {
      const match = [...table.values()].find((item) => item.entryId === values[':entryId'])
      return { Items: match ? [{ playerId: match.playerId, entryId: match.entryId }] : [] }
    }
    const ordered = byDistance()
    const start = input.ExclusiveStartKey
      ? ordered.findIndex((item) => item.playerId === input.ExclusiveStartKey.playerId) + 1
      : 0
    return { Items: ordered.slice(start, start + input.Limit) }
  })
  ddbMock.on(GetCommand).callsFake((input) => ({ Item: table.get(input.Key.playerId) }))
  ddbMock.on(BatchGetCommand).callsFake((input) => {
    const [[tableName, { Keys }]] = Object.entries(input.RequestItems) as [string, { Keys: { playerId: string }[] }][]
    return { Responses: { [tableName]: Keys.map((key) => table.get(key.playerId)).filter(Boolean) } }
  })
  ddbMock.on(UpdateCommand).callsFake((input) => {
    const item = table.get(input.Key.playerId)
    if (!item) throw new ConditionalCheckFailedException({ message: 'no', $metadata: {} })
    item.entryId ??= input.ExpressionAttributeValues[':entryId']
    return { Attributes: { entryId: item.entryId } }
  })
  return table
}

/**
 * Serves rate-limit counters from memory, the way DynamoDB would: a count
 * per key goes up by one unless the condition finds it already at the limit.
 */
function serveCounters(): Map<string, number> {
  const counts = new Map<string, number>()
  rateMock.on(UpdateItemCommand).callsFake((input) => {
    const key = input.Key.key.S as string
    const limit = Number(input.ExpressionAttributeValues[':limit'].N)
    const count = counts.get(key) ?? 0
    if (count >= limit) throw new ConditionalCheckFailedException({ message: 'limited', $metadata: {} })
    counts.set(key, count + 1)
    return {}
  })
  return counts
}

// 2026-01-01T00:00:00Z, the start of a rate-limit window.
const START = Date.UTC(2026, 0, 1)
let now = START

describe('Paper Plane Lambda handler', () => {
  beforeEach(() => {
    ddbMock.reset()
    rateMock.reset()
    secretsMock.reset()
    secretsMock
      .on(GetSecretValueCommand, { SecretId: process.env.ORIGIN_SECRET_ARN })
      .resolves({ SecretString: ORIGIN_SECRET })
    serveCounters()
    now = START
    jest.spyOn(Date, 'now').mockImplementation(() => now)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('POST /paper-plane/submissions', () => {
    it('rejects a submission from another simulation version with a distinct please-reload error', async () => {
      const result = await handler(submitEvent(submission({ simulationVersion: SERVER_VERSION + 1 })))

      expect(result.statusCode).toBe(409)
      expect(bodyOf(result)).toEqual({
        error: 'version-mismatch',
        message: 'Paper Plane has been updated. Please reload to keep playing.',
      })
      expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
    })

    it('rejects an invalid design with every reason core gives', async () => {
      const overBudget = {
        ...validDesign,
        wing: [
          { x: 0, y: 0 },
          { x: 105, y: 0 },
          { x: 105, y: 297 },
          { x: 0, y: 297 },
        ],
        noseFolds: 9,
      }

      const result = await handler(submitEvent(submission({ design: overBudget })))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result)).toEqual({
        error: 'invalid-design',
        message: 'This plane cannot be flown.',
        reasons: [{ code: 'out-of-range', field: 'noseFolds' }, { code: 'over-budget' }],
      })
      expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
    })

    it.each([
      ['too-short', '  ab  ', 'Names must be at least 3 characters.'],
      ['too-long', 'abcdefghijklmnopq', 'Names must be at most 16 characters.'],
      ['invalid-characters', 'Ace!', 'Names may only use letters, numbers, spaces, hyphens and underscores.'],
      ['invalid-characters', 'Pilot<script>', 'Names may only use letters, numbers, spaces, hyphens and underscores.'],
      // Cyrillic а and с look like Latin a and c, and would dodge the block list
      ['invalid-characters', 'big саt shіt', 'Names may only use letters, numbers, spaces, hyphens and underscores.'],
      ['blocked', 'Big Shit', 'That name is not allowed.'],
      ['blocked', 'f_u-c k', 'That name is not allowed.'],
      ['missing', undefined, 'Choose a display name.'],
    ])('rejects a %s name (%p) with a clear message', async (reason, displayName, message) => {
      const result = await handler(submitEvent(submission({ displayName })))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result)).toEqual({ error: 'invalid-name', reason, message })
      expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
    })

    it.each([[50], [140], [220]])('accepts a release height of %i cm and stores only the throw fields', async (releaseHeight) => {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock.on(QueryCommand).resolves({ Count: 0 })

      const result = await handler(submitEvent(submission({ throw: { ...validThrow, releaseHeight, spin: 3 } })))

      expect(result.statusCode).toBe(200)
      const [update] = ddbMock.commandCalls(UpdateCommand)
      expect(update.args[0].input.ExpressionAttributeValues?.[':throw']).toEqual({ angle: 10, power: 60, releaseHeight })
    })

    it('stores a different distance for the same design and angle thrown from different heights', async () => {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock.on(QueryCommand).resolves({ Count: 0 })

      for (const releaseHeight of [50, 140, 220]) {
        await handler(submitEvent(submission({ throw: { ...validThrow, releaseHeight } })))
      }

      const stored = ddbMock
        .commandCalls(UpdateCommand)
        .map((call) => call.args[0].input.ExpressionAttributeValues?.[':distance'] as number)
      expect(new Set(stored).size).toBe(3)
      // A shoulder-height release flies further than a crouch.
      expect(stored[1]).toBeGreaterThan(stored[0])
    })

    it('stores a new best using the distance it simulates itself, ignoring any distance the client claims', async () => {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock.on(QueryCommand).resolves({ Count: 4 })
      const expected = simulateFlight(validDesign, validThrow, CALM_CONDITIONS).distance

      const result = await handler(submitEvent(submission({ distance: 9999, displayName: '  Ace Pilot ' })))

      expect(result.statusCode).toBe(200)
      expect(expected).toBeGreaterThan(0)
      expect(bodyOf(result)).toEqual({ distance: expected, newBest: true, rank: 5 })

      const [update] = ddbMock.commandCalls(UpdateCommand)
      const input = update.args[0].input
      expect(input.TableName).toBe('test-paper-plane-entries')
      expect(input.Key).toEqual({ playerId: PLAYER_ID })
      expect(input.ExpressionAttributeValues).toMatchObject({
        ':distance': expected,
        ':displayName': 'Ace Pilot',
        ':design': validDesign,
        ':throw': validThrow,
        ':simulationVersion': SERVER_VERSION,
        ':entryId': expect.stringMatching(UUID),
      })
      // A random public ID, unrelated to the player ID and kept once set.
      expect(input.ExpressionAttributeValues?.[':entryId']).not.toBe(PLAYER_ID)
      expect(input.UpdateExpression).toContain('entryId = if_not_exists(entryId, :entryId)')
      expect(input.ConditionExpression).toBe('attribute_not_exists(playerId) OR #distance < :distance')
    })

    it('ranks the new best by counting entries strictly further, across every page', async () => {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock
        .on(QueryCommand)
        .resolvesOnce({ Count: 7, LastEvaluatedKey: { playerId: 'x', board: 'all', distance: 80 } })
        .resolvesOnce({ Count: 2 })
      const expected = simulateFlight(validDesign, validThrow, CALM_CONDITIONS).distance

      const result = await handler(submitEvent(submission()))

      expect(bodyOf(result).rank).toBe(10)
      const queries = ddbMock.commandCalls(QueryCommand).map((call) => call.args[0].input)
      expect(queries[0]).toMatchObject({
        IndexName: 'by-distance',
        KeyConditionExpression: '#board = :board AND #distance > :distance',
        ExpressionAttributeValues: { ':board': 'all', ':distance': expected },
        Select: 'COUNT',
      })
      expect(queries[1].ExclusiveStartKey).toEqual({ playerId: 'x', board: 'all', distance: 80 })
    })

    it('keeps the stored best when the throw does not beat it, and still reports distance and rank', async () => {
      ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'no', $metadata: {} }))
      ddbMock.on(GetCommand).resolves({ Item: { playerId: PLAYER_ID, distance: 500, displayName: 'Ace Pilot' } })
      ddbMock.on(QueryCommand).resolves({ Count: 2 })
      const expected = simulateFlight(validDesign, validThrow, CALM_CONDITIONS).distance

      const result = await handler(submitEvent(submission()))

      expect(result.statusCode).toBe(200)
      expect(bodyOf(result)).toEqual({ distance: expected, newBest: false, rank: 3 })
      expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input.ExpressionAttributeValues).toEqual({
        ':board': 'all',
        ':distance': 500,
      })
    })

    it('rescores a stored best from older physics before judging a submission against it', async () => {
      // Under the old physics this throw went 500 m; under today's it falls far short.
      const weakThrow = { angle: 0, power: 10, releaseHeight: 60 }
      const stored = {
        playerId: PLAYER_ID,
        entryId: ENTRY_ID,
        board: 'all',
        displayName: 'Ace Pilot',
        design: validDesign,
        throw: weakThrow,
        distance: 500,
        simulationVersion: SERVER_VERSION - 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }
      const table = serveTable([stored])
      ddbMock.on(UpdateCommand).callsFake((input) => {
        const item = table.get(input.Key.playerId)!
        const values = input.ExpressionAttributeValues
        const holds = input.ConditionExpression.includes('updatedAt = :updatedAt')
          ? item.updatedAt === values[':updatedAt']
          : (item.distance as number) < values[':distance']
        if (!holds) throw new ConditionalCheckFailedException({ message: 'no', $metadata: {} })
        for (const [name, value] of Object.entries(values)) {
          if (!['entryId', 'now', 'updatedAt'].includes(name.slice(1))) item[name.slice(1)] = value
        }
        return {}
      })
      const expected = simulateFlight(validDesign, validThrow, CALM_CONDITIONS).distance
      expect(simulateFlight(validDesign, weakThrow, CALM_CONDITIONS).distance).toBeLessThan(expected)

      const result = await handler(submitEvent(submission()))

      expect(bodyOf(result)).toMatchObject({ distance: expected, newBest: true })
      expect(table.get(PLAYER_ID)).toMatchObject({ distance: expected, throw: validThrow, simulationVersion: SERVER_VERSION })
    })

    it('accepts a name that only contains a blocked word inside an ordinary word', async () => {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock.on(QueryCommand).resolves({ Count: 0 })

      const result = await handler(submitEvent(submission({ displayName: 'Scunthorpe' })))

      expect(result.statusCode).toBe(200)
    })

    it.each([
      ['an angle off the half-degree grid', { ...validThrow, angle: 10.25 }],
      ['an angle above 60°', { ...validThrow, angle: 60.5 }],
      ['an angle below -30°', { ...validThrow, angle: -30.5 }],
      ['a fractional power', { ...validThrow, power: 60.5 }],
      ['a power above 100%', { ...validThrow, power: 101 }],
      ['a missing release height', { angle: 10, power: 60 }],
      ['a fractional release height', { ...validThrow, releaseHeight: 140.5 }],
      ['a release height below 50 cm', { ...validThrow, releaseHeight: 49 }],
      ['a release height above 220 cm', { ...validThrow, releaseHeight: 221 }],
      ['a release height that is not a number', { ...validThrow, releaseHeight: '140' }],
      ['a missing throw', undefined],
    ])('rejects %s', async (_label, thrown) => {
      const result = await handler(submitEvent(submission({ throw: thrown })))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result)).toEqual({
        error: 'invalid-throw',
        message:
          'Throws need an angle from -30° to 60° in 0.5° steps, a power from 0 to 100 in 1% steps ' +
          'and a release height from 50 to 220 cm in whole centimetres.',
      })
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it.each([['not-a-uuid'], [undefined], [42]])('rejects a malformed player ID (%p)', async (playerId) => {
      const result = await handler(submitEvent(submission({ playerId })))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-player')
    })

    it('rejects a body that is not JSON', async () => {
      const result = await handler(submitEvent('{not json'))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-request')
    })

    it('reports an internal error when DynamoDB fails', async () => {
      ddbMock.on(UpdateCommand).rejects(new Error('boom'))

      const result = await handler(submitEvent(submission()))

      expect(result.statusCode).toBe(500)
    })

    it('rejects a design that is not an object', async () => {
      const result = await handler(submitEvent(submission({ design: 'paper' })))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-design')
    })
  })
  describe('PUT /paper-plane/players/{playerId}/name', () => {
    function renameEvent(playerId: string, body: unknown): APIGatewayProxyEventV2 {
      return makeEvent('PUT /paper-plane/players/{playerId}/name', {
        rawPath: `/paper-plane/players/${playerId}/name`,
        pathParameters: { playerId },
        body: JSON.stringify(body),
      })
    }

    it('renames the player\'s entry to the trimmed name', async () => {
      ddbMock.on(UpdateCommand).resolves({})

      const result = await handler(renameEvent(PLAYER_ID, { displayName: '  Captain Fold ' }))

      expect(result.statusCode).toBe(200)
      expect(bodyOf(result)).toEqual({ displayName: 'Captain Fold' })
      const input = ddbMock.commandCalls(UpdateCommand)[0].args[0].input
      expect(input.Key).toEqual({ playerId: PLAYER_ID })
      expect(input.ExpressionAttributeValues).toMatchObject({ ':displayName': 'Captain Fold' })
      expect(input.ConditionExpression).toBe('attribute_exists(playerId)')
    })

    it.each([
      ['too-short', 'ab'],
      ['too-long', 'abcdefghijklmnopq'],
      ['invalid-characters', 'Ace!'],
      ['blocked', 'sh1t pilot'],
    ])('rejects a %s name under the same rules as submit', async (reason, displayName) => {
      const result = await handler(renameEvent(PLAYER_ID, { displayName }))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result)).toMatchObject({ error: 'invalid-name', reason })
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it('returns 404 when the player has no entry yet', async () => {
      ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'no', $metadata: {} }))

      const result = await handler(renameEvent(PLAYER_ID, { displayName: 'Captain Fold' }))

      expect(result.statusCode).toBe(404)
      expect(bodyOf(result).error).toBe('no-entry')
    })

    it('rejects a malformed player ID', async () => {
      const result = await handler(renameEvent('nope', { displayName: 'Captain Fold' }))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-player')
    })
  })

  describe('GET /paper-plane/players/{playerId}', () => {
    function entryEvent(playerId: string): APIGatewayProxyEventV2 {
      return makeEvent('GET /paper-plane/players/{playerId}', {
        rawPath: `/paper-plane/players/${playerId}`,
        pathParameters: { playerId },
      })
    }

    const silhouette = { wing: [{ x: 0, y: 100 }, { x: 50, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 180 }, { x: 50, y: 180 }, { x: 0, y: 180 }] }

    it('returns the entry and its rank, never the raw design or throw', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: {
          playerId: PLAYER_ID,
          entryId: ENTRY_ID,
          board: 'all',
          displayName: 'Ace Pilot',
          design: validDesign,
          throw: validThrow,
          distance: 42.5,
          silhouette,
          simulationVersion: SERVER_VERSION,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
        },
      })
      ddbMock.on(QueryCommand).resolves({ Count: 11 })

      const result = await handler(entryEvent(PLAYER_ID))

      expect(result.statusCode).toBe(200)
      expect(bodyOf(result)).toEqual({
        entryId: ENTRY_ID,
        rank: 12,
        displayName: 'Ace Pilot',
        distance: 42.5,
        silhouette,
      })
      for (const field of [...PRIVATE_FIELDS, PLAYER_ID]) {
        expect(result.body).not.toContain(field)
      }
    })

    it('gives an entry stored before entry IDs existed a random one, and keeps it', async () => {
      serveTable([{ playerId: PLAYER_ID, board: 'all', displayName: 'Ace Pilot', distance: 42.5, silhouette }])

      const first = bodyOf(await handler(entryEvent(PLAYER_ID)))
      const second = bodyOf(await handler(entryEvent(PLAYER_ID)))

      expect(first.entryId).toEqual(expect.stringMatching(UUID))
      expect(first.entryId).not.toBe(PLAYER_ID)
      expect(second.entryId).toBe(first.entryId)
    })

    it('returns 404 when the player has no entry', async () => {
      ddbMock.on(GetCommand).resolves({})

      const result = await handler(entryEvent(PLAYER_ID))

      expect(result.statusCode).toBe(404)
      expect(bodyOf(result).error).toBe('no-entry')
    })

    it('rejects a malformed player ID without reading the table', async () => {
      const result = await handler(entryEvent('nope'))

      expect(result.statusCode).toBe(400)
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0)
    })
  })

  describe('GET /paper-plane/entries', () => {
    const silhouette = { wing: [{ x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 180 }, { x: 0, y: 180 }] }

    /** A stored entry, private fields and all; `legacy` entries predate entry IDs. */
    function entry(n: number, distance: number, { legacy = false } = {}): Record<string, unknown> {
      const suffix = String(n).padStart(12, '0')
      return {
        playerId: `00000000-0000-4000-8000-${suffix}`,
        ...(legacy ? {} : { entryId: `eeeeeeee-0000-4000-8000-${suffix}` }),
        board: 'all',
        distance,
        displayName: `Pilot ${n}`,
        silhouette,
        design: validDesign,
        throw: validThrow,
      }
    }

    function listEvent(cursor?: string): APIGatewayProxyEventV2 {
      return makeEvent('GET /paper-plane/entries', {
        rawPath: '/paper-plane/entries',
        queryStringParameters: cursor === undefined ? undefined : { cursor },
      })
    }

    async function walk(): Promise<Record<string, unknown>[]> {
      const seen: Record<string, unknown>[] = []
      let cursor: string | undefined
      let pages = 0
      do {
        // A cursor that never advances would loop forever.
        expect(++pages).toBeLessThanOrEqual(10)
        const result = await handler(listEvent(cursor))
        expect(result.statusCode).toBe(200)
        const body = bodyOf(result) as { entries: Record<string, unknown>[]; nextCursor?: string }
        expect(body.entries.length).toBeLessThanOrEqual(10)
        seen.push(...body.entries)
        cursor = body.nextCursor
      } while (cursor)
      return seen
    }

    it('returns the top 10 entries in distance order with ranks and a cursor for the next page, never private fields', async () => {
      const entries = Array.from({ length: 11 }, (_, i) => entry(i + 1, 100 - i))
      serveTable(entries)

      const result = await handler(listEvent())

      expect(result.statusCode).toBe(200)
      const body = bodyOf(result) as { entries: Record<string, unknown>[]; nextCursor?: string }
      expect(body.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      expect(body.entries[0]).toEqual({
        entryId: entries[0].entryId,
        rank: 1,
        displayName: 'Pilot 1',
        distance: 100,
        silhouette,
      })
      expect(typeof body.nextCursor).toBe('string')
      for (const field of [...PRIVATE_FIELDS, entries[0].playerId as string]) {
        expect(result.body).not.toContain(field)
      }
    })

    it('walks the whole board by following cursors, without gaps or duplicates, ties sharing a rank', async () => {
      const distances = [100, 99, 98, 97, 96, 95, 94, 93, 90, 90, 90, 90, 80, 79, 78, 77, 76, 75, 75, 74, 73, 72, 71, 70, 60]
      serveTable(distances.map((distance, i) => entry(i + 1, distance)))

      const seen = await walk()

      expect(new Set(seen.map((e) => e.entryId)).size).toBe(25)
      expect(seen.map((e) => e.distance)).toEqual(distances)
      expect(seen.map((e) => e.rank)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 9, 13, 14, 15, 16, 17, 18, 18, 20, 21, 22, 23, 24, 25,
      ])
    })

    it('walks past entries stored before entry IDs existed, giving each a random entry ID that replays', async () => {
      // Entries 10 and 20 end their pages, so their cursors must resolve too.
      const legacy = new Set([3, 10, 20])
      const table = serveTable(Array.from({ length: 25 }, (_, i) => entry(i + 1, 100 - i, { legacy: legacy.has(i + 1) })))

      const seen = await walk()

      expect(seen).toHaveLength(25)
      expect(new Set(seen.map((e) => e.entryId)).size).toBe(25)
      for (const e of seen) expect(e.entryId).toEqual(expect.stringMatching(UUID))
      const assigned = seen[9].entryId as string
      expect(table.get('00000000-0000-4000-8000-000000000010')?.entryId).toBe(assigned)
      expect((await walk())[9].entryId).toBe(assigned)

      const replay = await handler(
        makeEvent('GET /paper-plane/entries/{entryId}/replay', { pathParameters: { entryId: assigned } }),
      )
      expect(replay.statusCode).toBe(200)
      expect(bodyOf(replay).displayName).toBe('Pilot 10')
    })

    it('gives no cursor on the last page, even when it is exactly full', async () => {
      serveTable(Array.from({ length: 10 }, (_, i) => entry(i + 1, 50 - i)))

      const body = bodyOf(await handler(listEvent()))

      expect(body.entries).toHaveLength(10)
      expect(body).not.toHaveProperty('nextCursor')
    })

    it('returns an empty board', async () => {
      serveTable([])

      const result = await handler(listEvent())

      expect(result.statusCode).toBe(200)
      expect(bodyOf(result)).toEqual({ entries: [] })
    })

    it.each([
      ['not base64 JSON', '!!!'],
      ['the wrong shape', Buffer.from(JSON.stringify({ d: 'far', e: 3 })).toString('base64url')],
      ['an entry no longer on the board', Buffer.from(JSON.stringify({ d: 50, e: ENTRY_ID })).toString('base64url')],
    ])('rejects a cursor that is %s', async (_label, cursor) => {
      serveTable([entry(1, 50)])

      const result = await handler(listEvent(cursor))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-cursor')
    })
  })

  describe('GET /paper-plane/entries/{entryId}/replay', () => {
    const silhouette = { wing: [{ x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 180 }, { x: 0, y: 180 }] }

    function replayEvent(entryId: string): APIGatewayProxyEventV2 {
      return makeEvent('GET /paper-plane/entries/{entryId}/replay', {
        rawPath: `/paper-plane/entries/${entryId}/replay`,
        pathParameters: { entryId },
      })
    }

    it('flies the stored design and throw again and returns the flight path and silhouette, never the design or throw', async () => {
      const flight = simulateFlight(validDesign, validThrow, CALM_CONDITIONS)
      serveTable([
        {
          playerId: PLAYER_ID,
          entryId: ENTRY_ID,
          board: 'all',
          displayName: 'Ace Pilot',
          design: validDesign,
          throw: validThrow,
          distance: flight.distance,
          silhouette,
          simulationVersion: SERVER_VERSION,
        },
      ])

      const result = await handler(replayEvent(ENTRY_ID))

      expect(result.statusCode).toBe(200)
      const body = bodyOf(result) as { flightPath: { x: number; y: number }[] }
      expect(body).toEqual({
        entryId: ENTRY_ID,
        displayName: 'Ace Pilot',
        distance: flight.distance,
        silhouette,
        flightPath: flight.path,
      })
      expect(body.flightPath.length).toBeGreaterThan(30)
      expect(body.flightPath[0]).toMatchObject({ t: 0, x: 0 })
      for (const field of [...PRIVATE_FIELDS, PLAYER_ID]) {
        expect(result.body).not.toContain(field)
      }
    })

    it('flies a throw stored before release heights existed from the shoulder, 140 cm', async () => {
      const { releaseHeight: _, ...oldThrow } = validThrow
      const fromShoulder = simulateFlight(validDesign, { ...oldThrow, releaseHeight: 140 }, CALM_CONDITIONS)
      serveTable([
        {
          playerId: PLAYER_ID,
          entryId: ENTRY_ID,
          board: 'all',
          displayName: 'Ace Pilot',
          design: validDesign,
          throw: oldThrow,
          distance: fromShoulder.distance,
          silhouette,
          simulationVersion: SERVER_VERSION,
        },
      ])

      const result = await handler(replayEvent(ENTRY_ID))

      expect(result.statusCode).toBe(200)
      expect(bodyOf(result).flightPath).toEqual(fromShoulder.path)
    })

    it('returns 404 for an unknown entry', async () => {
      serveTable([])

      const result = await handler(replayEvent(ENTRY_ID))

      expect(result.statusCode).toBe(404)
      expect(bodyOf(result).error).toBe('no-entry')
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0)
    })

    it.each([['not-a-uuid'], ['a'.repeat(32)]])('returns 404 for a malformed entry ID (%p) without reading the table', async (entryId) => {
      const result = await handler(replayEvent(entryId))

      expect(result.statusCode).toBe(404)
      expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
    })
  })

  describe('rate limiting', () => {
    const PLAYER_LIMIT = 20
    const OTHER_PLAYER_ID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'
    const IP_LIMIT = 60

    /** A distinct player for each n, so only the IP limit can bite. */
    const playerNumber = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

    /** The headers CloudFront adds for the viewer at `address` (ip:port). */
    const throughCloudFront = (address: string) => ({
      'cloudfront-viewer-address': address,
      'x-origin-verify': ORIGIN_SECRET,
    })

    /** A submission as CloudFront passes it on, from the viewer at `address` (ip:port). */
    function submitFrom(address: string, playerId: string): APIGatewayProxyEventV2 {
      const event = submitEvent(submission({ playerId }))
      return { ...event, headers: throughCloudFront(address) }
    }

    /** A submission sent straight to the API from `sourceIp`, with whatever headers it chose. */
    function submitDirect(sourceIp: string, playerId: string, headers: Record<string, string>): APIGatewayProxyEventV2 {
      const event = submitEvent(submission({ playerId }))
      return {
        ...event,
        headers,
        requestContext: { ...event.requestContext, http: { ...event.requestContext.http, sourceIp } },
      }
    }

    function acceptSubmissions(): void {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock.on(QueryCommand).resolves({ Count: 0 })
    }

    it('turns a player away with a 429 once they pass their submissions for the minute', async () => {
      acceptSubmissions()

      for (let i = 0; i < PLAYER_LIMIT; i++) {
        expect((await handler(submitEvent(submission()))).statusCode).toBe(200)
      }
      const result = await handler(submitEvent(submission()))

      expect(result.statusCode).toBe(429)
      expect(result.headers).toMatchObject({ 'Retry-After': '60' })
      expect(bodyOf(result)).toEqual({
        error: 'rate-limited',
        message: 'Too many requests. Wait a minute and try again.',
      })
      // Nothing past the limit is flown or stored.
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(PLAYER_LIMIT)
    })

    it('lets a limited player submit again once the minute is over', async () => {
      acceptSubmissions()
      for (let i = 0; i < PLAYER_LIMIT; i++) await handler(submitEvent(submission()))

      now = START + 45_000
      const limited = await handler(submitEvent(submission()))
      now = START + 60_000
      const result = await handler(submitEvent(submission()))

      expect(limited.statusCode).toBe(429)
      expect(limited.headers).toMatchObject({ 'Retry-After': '15' })
      expect(result.statusCode).toBe(200)
    })

    it.each([
      ['IPv4', '203.0.113.7', '203.0.113.99'],
      ['IPv6', '2001:db8::7', '2001:db8::99'],
      ['bracketed IPv6', '[2001:db8::7]', '[2001:db8::99]'],
    ])('turns an %s address away once it passes its submissions for the minute, whichever players send them', async (_label, ip, otherIp) => {
      acceptSubmissions()

      for (let n = 0; n < IP_LIMIT; n++) {
        // Each connection has its own port; the limit is on the address.
        expect((await handler(submitFrom(`${ip}:${40000 + n}`, playerNumber(n)))).statusCode).toBe(200)
      }
      const limited = await handler(submitFrom(`${ip}:50000`, playerNumber(IP_LIMIT)))
      const otherAddress = await handler(submitFrom(`${otherIp}:50000`, playerNumber(IP_LIMIT)))
      now = START + 60_000
      const nextMinute = await handler(submitFrom(`${ip}:50001`, playerNumber(IP_LIMIT)))

      expect(limited.statusCode).toBe(429)
      expect(bodyOf(limited).error).toBe('rate-limited')
      expect(otherAddress.statusCode).toBe(200)
      expect(nextMinute.statusCode).toBe(200)
    })

    it('limits by the connecting address when there is no CloudFront viewer address', async () => {
      acceptSubmissions()
      const direct = (n: number) => {
        const event = submitEvent(submission({ playerId: playerNumber(n) }))
        return { ...event, requestContext: { ...event.requestContext, http: { ...event.requestContext.http, sourceIp: '198.51.100.4' } } }
      }

      for (let n = 0; n < IP_LIMIT; n++) await handler(direct(n))
      const result = await handler(direct(IP_LIMIT))

      expect(result.statusCode).toBe(429)
    })

    it.each([
      ['no origin header', {}],
      ['the wrong origin header', { 'x-origin-verify': 'guessed-secret' }],
    ])('ignores a viewer address sent straight to the API with %s, and limits by the connecting address', async (_label, origin) => {
      acceptSubmissions()
      // A fresh forged viewer address on every request.
      const forged = (n: number) => submitDirect('198.51.100.4', playerNumber(n), {
        'cloudfront-viewer-address': `203.0.113.${n % 250}:${40000 + n}`,
        ...origin,
      })

      for (let n = 0; n < IP_LIMIT; n++) expect((await handler(forged(n))).statusCode).toBe(200)
      const result = await handler(forged(IP_LIMIT))

      expect(result.statusCode).toBe(429)
    })

    /**
     * Moves the clock past any origin secret the handler has cached in
     * earlier tests, so the next request has to read it again.
     */
    let cacheLifetimes = 0
    function pastCachedOriginSecret(): void {
      cacheLifetimes += 1
      now = START + cacheLifetimes * 24 * 60 * 60_000
    }

    it('reads the origin secret once for many requests, not on every request', async () => {
      acceptSubmissions()
      pastCachedOriginSecret()
      for (let n = 0; n < 3; n++) await handler(submitFrom(`203.0.113.7:${40000 + n}`, playerNumber(n)))

      expect(secretsMock.commandCalls(GetSecretValueCommand)).toHaveLength(1)
    })

    it('reads the origin secret again after five minutes, so a rotated secret is picked up', async () => {
      acceptSubmissions()
      pastCachedOriginSecret()
      await handler(submitFrom('203.0.113.7:40000', playerNumber(0)))
      now += 4 * 60_000
      await handler(submitFrom('203.0.113.7:40001', playerNumber(1)))
      now += 2 * 60_000
      await handler(submitFrom('203.0.113.7:40002', playerNumber(2)))

      expect(secretsMock.commandCalls(GetSecretValueCommand)).toHaveLength(2)
    })

    it('keeps taking writes when the origin secret cannot be read, limiting them by the connecting address', async () => {
      acceptSubmissions()
      secretsMock.on(GetSecretValueCommand).rejects(new Error('Secrets Manager is down'))
      pastCachedOriginSecret()
      const throughEdge = (n: number) => {
        const event = submitFrom(`203.0.113.${n % 250}:${40000 + n}`, playerNumber(n))
        return { ...event, requestContext: { ...event.requestContext, http: { ...event.requestContext.http, sourceIp: '198.51.100.4' } } }
      }

      for (let n = 0; n < IP_LIMIT; n++) expect((await handler(throughEdge(n))).statusCode).toBe(200)
      const result = await handler(throughEdge(IP_LIMIT))

      expect(result.statusCode).toBe(429)
    })

    function renameFrom(address: string, playerId: string): APIGatewayProxyEventV2 {
      return makeEvent('PUT /paper-plane/players/{playerId}/name', {
        rawPath: `/paper-plane/players/${playerId}/name`,
        pathParameters: { playerId },
        headers: throughCloudFront(address),
        body: JSON.stringify({ displayName: 'Captain Fold' }),
      })
    }

    it('counts renames and submissions against the same player limit', async () => {
      acceptSubmissions()
      for (let i = 0; i < PLAYER_LIMIT / 2; i++) {
        await handler(submitEvent(submission()))
        expect((await handler(renameFrom(`203.0.113.7:${40000 + i}`, PLAYER_ID))).statusCode).toBe(200)
      }

      const rename = await handler(renameFrom('203.0.113.7:50000', PLAYER_ID))
      const submit = await handler(submitEvent(submission()))

      expect(rename.statusCode).toBe(429)
      expect(submit.statusCode).toBe(429)
      expect(bodyOf(rename).error).toBe('rate-limited')
    })

    it('turns renames away once an address passes its limit', async () => {
      acceptSubmissions()
      for (let n = 0; n < IP_LIMIT; n++) await handler(renameFrom(`203.0.113.7:${40000 + n}`, playerNumber(n)))

      const result = await handler(renameFrom('203.0.113.7:50000', playerNumber(IP_LIMIT)))

      expect(result.statusCode).toBe(429)
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(IP_LIMIT)
    })

    it('limits each player separately', async () => {
      acceptSubmissions()
      for (let i = 0; i < PLAYER_LIMIT; i++) await handler(submitEvent(submission()))

      const result = await handler(submitEvent(submission({ playerId: OTHER_PLAYER_ID })))

      expect(result.statusCode).toBe(200)
    })
  })

  it('returns 404 for an unknown route', async () => {
    const result = await handler(makeEvent('GET /paper-plane/nowhere'))

    expect(result.statusCode).toBe(404)
  })
})
