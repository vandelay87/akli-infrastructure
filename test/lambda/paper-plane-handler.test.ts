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
      expect(bodyOf(result)).toEqual({ rank: 12, displayName: 'Ace Pilot', distance: 42.5, silhouette })
      expect(result.body).not.toContain('noseFolds')
      expect(result.body).not.toContain('power')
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

  it('returns 404 for an unknown route', async () => {
    const result = await handler(makeEvent('GET /paper-plane/nowhere'))

    expect(result.statusCode).toBe(404)
  })
})
