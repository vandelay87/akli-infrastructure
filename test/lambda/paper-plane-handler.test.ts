import { createHash } from 'node:crypto'
import { CALM_CONDITIONS, simulateFlight } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { mockClient } from 'aws-sdk-client-mock'

const ddbMock = mockClient(DynamoDBDocumentClient)

process.env.TABLE_NAME = 'test-paper-plane-entries'

// Import handler after mock setup
import { handler } from '../../lambda/paper-plane-handler'

const PLAYER_ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'
const SERVER_VERSION = 1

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

const validThrow = { angle: 10, power: 60 }

/** The public entry ID: the first 128 bits of the player ID's SHA-256, in hex. */
function entryIdFor(playerId: string): string {
  return createHash('sha256').update(playerId).digest('hex').slice(0, 32)
}

/** The fields an entry keeps private: none may appear in a read response. */
const PRIVATE_FIELDS = ['playerId', 'design', 'noseFolds', 'elevatorBend', 'wingtipFold', 'throw', 'angle', 'power']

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

describe('Paper Plane Lambda handler', () => {
  beforeEach(() => {
    ddbMock.reset()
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
        ':entryId': entryIdFor(PLAYER_ID),
      })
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

    it('accepts a name that only contains a blocked word inside an ordinary word', async () => {
      ddbMock.on(UpdateCommand).resolves({})
      ddbMock.on(QueryCommand).resolves({ Count: 0 })

      const result = await handler(submitEvent(submission({ displayName: 'Scunthorpe' })))

      expect(result.statusCode).toBe(200)
    })

    it.each([
      ['an angle off the half-degree grid', { angle: 10.25, power: 60 }],
      ['an angle above 60°', { angle: 60.5, power: 60 }],
      ['an angle below -30°', { angle: -30.5, power: 60 }],
      ['a fractional power', { angle: 10, power: 60.5 }],
      ['a power above 100%', { angle: 10, power: 101 }],
      ['a missing throw', undefined],
    ])('rejects %s', async (_label, thrown) => {
      const result = await handler(submitEvent(submission({ throw: thrown })))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-throw')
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
      // Renaming also gives an entry stored before entry IDs existed its public ID.
      expect(input.ExpressionAttributeValues).toMatchObject({
        ':displayName': 'Captain Fold',
        ':entryId': entryIdFor(PLAYER_ID),
      })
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
        entryId: entryIdFor(PLAYER_ID),
        rank: 12,
        displayName: 'Ace Pilot',
        distance: 42.5,
        silhouette,
      })
      for (const field of [...PRIVATE_FIELDS, PLAYER_ID]) {
        expect(result.body).not.toContain(field)
      }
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

    /** A board row as the by-distance index holds it: keys plus public fields only. */
    function row(n: number, distance: number): Record<string, unknown> {
      const playerId = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
      return { playerId, board: 'all', distance, displayName: `Pilot ${n}`, silhouette }
    }

    function listEvent(cursor?: string): APIGatewayProxyEventV2 {
      return makeEvent('GET /paper-plane/entries', {
        rawPath: '/paper-plane/entries',
        queryStringParameters: cursor === undefined ? undefined : { cursor },
      })
    }

    it('returns the top 10 entries in distance order with ranks and a cursor for the next page', async () => {
      // Even if the index ever projected the private fields, the list must not pass them on.
      const rows: Record<string, unknown>[] = Array.from({ length: 11 }, (_, i) => ({ ...row(i + 1, 100 - i), design: validDesign, throw: validThrow }))
      ddbMock.on(QueryCommand, { Select: 'COUNT' }).callsFake((input) => ({
        Count: rows.filter((r) => (r.distance as number) > input.ExpressionAttributeValues[':distance']).length,
      }))
      ddbMock.on(QueryCommand, { IndexName: 'by-distance', ScanIndexForward: false }).resolves({ Items: rows })

      const result = await handler(listEvent())

      expect(result.statusCode).toBe(200)
      const body = bodyOf(result) as { entries: Record<string, unknown>[]; nextCursor?: string }
      expect(body.entries).toHaveLength(10)
      expect(body.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      expect(body.entries[0]).toEqual({
        entryId: expect.stringMatching(/^[0-9a-f]{32}$/),
        rank: 1,
        displayName: 'Pilot 1',
        distance: 100,
        silhouette,
      })
      expect(typeof body.nextCursor).toBe('string')
      for (const field of [...PRIVATE_FIELDS, rows[0].playerId as string]) {
        expect(result.body).not.toContain(field)
      }
    })

    /**
     * Serves the mocked table from an in-memory board, the way DynamoDB
     * would: the by-distance index furthest first (ties in a fixed order),
     * rank counts, and the by-entry lookup.
     */
    function serveBoard(rows: Record<string, unknown>[]): void {
      const ordered = [...rows].sort(
        (a, b) => (b.distance as number) - (a.distance as number) || String(b.playerId).localeCompare(String(a.playerId)),
      )
      ddbMock.on(QueryCommand).callsFake((input) => {
        const values = input.ExpressionAttributeValues
        if (input.Select === 'COUNT') {
          return { Count: ordered.filter((r) => (r.distance as number) > values[':distance']).length }
        }
        if (input.IndexName === 'by-entry') {
          const match = ordered.find((r) => entryIdFor(r.playerId as string) === values[':entryId'])
          return { Items: match ? [{ playerId: match.playerId, entryId: values[':entryId'] }] : [] }
        }
        const start = input.ExclusiveStartKey
          ? ordered.findIndex((r) => r.playerId === input.ExclusiveStartKey.playerId) + 1
          : 0
        return { Items: ordered.slice(start, start + input.Limit) }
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

    it('walks the whole board by following cursors, without gaps or duplicates, ties sharing a rank', async () => {
      const distances = [100, 99, 98, 97, 96, 95, 94, 93, 90, 90, 90, 90, 80, 79, 78, 77, 76, 75, 75, 74, 73, 72, 71, 70, 60]
      const rows = distances.map((distance, i) => row(i + 1, distance))
      serveBoard(rows)

      const seen = await walk()

      expect(seen).toHaveLength(25)
      expect(new Set(seen.map((e) => e.entryId)).size).toBe(25)
      expect(seen.map((e) => e.distance)).toEqual(distances)
      expect(seen.map((e) => e.rank)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 9, 13, 14, 15, 16, 17, 18, 18, 20, 21, 22, 23, 24, 25,
      ])
    })

    it('gives no cursor on the last page, even when it is exactly full', async () => {
      serveBoard(Array.from({ length: 10 }, (_, i) => row(i + 1, 50 - i)))

      const result = await handler(listEvent())

      const body = bodyOf(result)
      expect(body.entries).toHaveLength(10)
      expect(body).not.toHaveProperty('nextCursor')
    })

    it('returns an empty board', async () => {
      serveBoard([])

      const result = await handler(listEvent())

      expect(result.statusCode).toBe(200)
      expect(bodyOf(result)).toEqual({ entries: [] })
    })

    it.each([
      ['not base64 JSON', '!!!'],
      ['the wrong shape', Buffer.from(JSON.stringify({ d: 'far', e: 3 })).toString('base64url')],
      ['an entry no longer on the board', Buffer.from(JSON.stringify({ d: 50, e: 'a'.repeat(32) })).toString('base64url')],
    ])('rejects a cursor that is %s', async (_label, cursor) => {
      serveBoard([row(1, 50)])

      const result = await handler(listEvent(cursor))

      expect(result.statusCode).toBe(400)
      expect(bodyOf(result).error).toBe('invalid-cursor')
    })
  })

  describe('GET /paper-plane/entries/{entryId}/replay', () => {
    const ENTRY_ID = entryIdFor(PLAYER_ID)
    const silhouette = { wing: [{ x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 180 }, { x: 0, y: 180 }] }

    function replayEvent(entryId: string): APIGatewayProxyEventV2 {
      return makeEvent('GET /paper-plane/entries/{entryId}/replay', {
        rawPath: `/paper-plane/entries/${entryId}/replay`,
        pathParameters: { entryId },
      })
    }

    it('flies the stored design and throw again and returns the flight path and silhouette, never the design or throw', async () => {
      const flight = simulateFlight(validDesign, validThrow, CALM_CONDITIONS)
      ddbMock.on(QueryCommand, { IndexName: 'by-entry' }).resolves({ Items: [{ playerId: PLAYER_ID, entryId: ENTRY_ID }] })
      ddbMock.on(GetCommand, { Key: { playerId: PLAYER_ID } }).resolves({
        Item: {
          playerId: PLAYER_ID,
          board: 'all',
          entryId: ENTRY_ID,
          displayName: 'Ace Pilot',
          design: validDesign,
          throw: validThrow,
          distance: flight.distance,
          silhouette,
          simulationVersion: SERVER_VERSION,
        },
      })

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

    it('returns 404 for an unknown entry', async () => {
      ddbMock.on(QueryCommand, { IndexName: 'by-entry' }).resolves({ Items: [] })

      const result = await handler(replayEvent('b'.repeat(32)))

      expect(result.statusCode).toBe(404)
      expect(bodyOf(result).error).toBe('no-entry')
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0)
    })

    it.each([['not-hex'], ['A'.repeat(32)], [PLAYER_ID]])('returns 404 for a malformed entry ID (%p) without reading the table', async (entryId) => {
      const result = await handler(replayEvent(entryId))

      expect(result.statusCode).toBe(404)
      expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
    })
  })

  it('returns 404 for an unknown route', async () => {
    const result = await handler(makeEvent('GET /paper-plane/nowhere'))

    expect(result.statusCode).toBe(404)
  })
})
