import { SHOULDER_HEIGHT } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, ScanCommand, UpdateCommand, type ScanCommandInput, type UpdateCommandInput } from '@aws-sdk/lib-dynamodb'
import { mockClient } from 'aws-sdk-client-mock'
import { backfillEntries } from '../../scripts/paper-plane-backfill'

const ddbMock = mockClient(DynamoDBDocumentClient)

const TABLE = 'paper-plane-entries'
const PAGE_SIZE = 2
const UPDATED_AT = '2026-01-01T00:00:00.000Z'

type Item = Record<string, unknown> & { playerId: string }

const refused = () => new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} })

/**
 * An in-memory entries table behind the mocked document client. Scans come
 * back two Entries a page. Updates apply the backfill's meaning: each field
 * is set only if missing, and the write is refused when the Entry has gone
 * or already has both fields.
 */
function fakeTable(items: Item[]) {
  const table = new Map(items.map((item) => [item.playerId, structuredClone(item)]))
  
  ddbMock.on(ScanCommand).callsFake((input: ScanCommandInput) => {
    expect(input.TableName).toBe(TABLE)
    const keys = [...table.keys()].sort()
    const after = input.ExclusiveStartKey?.playerId as string | undefined
    const remaining = after === undefined ? keys : keys.filter((key) => key > after)
    const page = remaining.slice(0, PAGE_SIZE)
    return {
      Items: page.map((key) => structuredClone(table.get(key))),
      LastEvaluatedKey: remaining.length > PAGE_SIZE ? { playerId: page[page.length - 1] } : undefined,
    }
  })

  ddbMock.on(UpdateCommand).callsFake((input: UpdateCommandInput) => {
    expect(input.TableName).toBe(TABLE)
    const stored = table.get(input.Key!.playerId as string)
    const thrown = stored?.throw as Record<string, unknown> | undefined
    if (!stored || (stored.entryId !== undefined && (!thrown || thrown.releaseHeight !== undefined))) throw refused()
    const values = input.ExpressionAttributeValues ?? {}
    if (stored.entryId === undefined) stored.entryId = values[':entryId']
    if (thrown && thrown.releaseHeight === undefined) thrown.releaseHeight = values[':shoulderHeight']
    return {}
  })

  return table
}

const throwAt = (releaseHeight?: number) => ({
  angle: 10,
  power: 0.8,
  ...(releaseHeight === undefined ? {} : { releaseHeight }),
})

const entry = (playerId: string, fields: { entryId?: string; releaseHeight?: number } = {}): Item => ({
  playerId,
  ...(fields.entryId === undefined ? {} : { entryId: fields.entryId }),
  board: 'all',
  displayName: `Pilot ${playerId}`,
  distance: 30,
  throw: throwAt(fields.releaseHeight),
  updatedAt: UPDATED_AT,
})

let ids = 0
const run = () => backfillEntries({ client: DynamoDBDocumentClient.from(new DynamoDBClient({})), tableName: TABLE, newEntryId: () => `new-${++ids}`, shoulderHeight: SHOULDER_HEIGHT })

beforeEach(() => {
  ddbMock.reset()
  ids = 0
})

it('gives every Entry across every page the Entry ID and release height it is missing', async () => {
  const table = fakeTable([entry('p1'), entry('p2'), entry('p3'), entry('p4'), entry('p5')])

  const changed = await run()

  expect(changed).toBe(5)
  for (const stored of table.values()) {
    expect(stored.entryId).toMatch(/^new-/)
    expect(stored.throw).toMatchObject({ releaseHeight: SHOULDER_HEIGHT })
  }
  expect(new Set([...table.values()].map(({ entryId }) => entryId)).size).toBe(5)
})

it('keeps the Entry ID and release height an Entry already has, filling in only what is missing', async () => {
  const table = fakeTable([
    entry('complete', { entryId: 'kept-id', releaseHeight: 90 }),
    entry('no-id', { releaseHeight: 200 }),
    entry('no-height', { entryId: 'kept-too' }),
  ])

  const changed = await run()

  expect(changed).toBe(2)
  expect(table.get('complete')).toMatchObject({ entryId: 'kept-id', throw: { releaseHeight: 90 } })
  expect(table.get('no-id')).toMatchObject({ entryId: expect.stringMatching(/^new-/), throw: { releaseHeight: 200 } })
  expect(table.get('no-height')).toMatchObject({ entryId: 'kept-too', throw: { releaseHeight: SHOULDER_HEIGHT } })
  expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(2)
})

it('never writes the update time, so a Rescore or submit running alongside is unaffected', async () => {
  const table = fakeTable([entry('p1'), entry('p2', { entryId: 'kept' }), entry('p3', { releaseHeight: 60 })])

  await run()

  for (const stored of table.values()) expect(stored.updatedAt).toBe(UPDATED_AT)
  for (const call of ddbMock.commandCalls(UpdateCommand)) {
    const { UpdateExpression, ExpressionAttributeNames = {} } = call.args[0].input
    expect(UpdateExpression).not.toContain('updatedAt')
    expect(Object.values(ExpressionAttributeNames)).not.toContain('updatedAt')
  }
})

it('changes nothing when run again over a backfilled table', async () => {
  const table = fakeTable([entry('p1'), entry('p2', { entryId: 'kept' }), entry('p3', { releaseHeight: 60 })])
  await run()
  const afterFirst = structuredClone([...table.values()])

  const changed = await run()

  expect(changed).toBe(0)
  expect([...table.values()]).toEqual(afterFirst)
})

it('gives an Entry with no throw only an Entry ID', async () => {
  const noThrow = (entryId?: string): Item => {
    const { throw: _thrown, ...rest } = entry(entryId ? 'done' : 'missing', { entryId })
    return rest
  }
  const table = fakeTable([noThrow(), noThrow('kept')])

  const changed = await run()

  expect(changed).toBe(1)
  expect(table.get('missing')).toMatchObject({ entryId: 'new-1' })
  expect(table.get('missing')).not.toHaveProperty('throw')
  expect(table.get('done')).toMatchObject({ entryId: 'kept' })
  expect(ddbMock.commandCalls(UpdateCommand)[0].args[0].input.UpdateExpression).not.toContain('releaseHeight')
})

it('does not count an Entry that was deleted or completed after it was scanned', async () => {
  fakeTable([entry('p1')])
  ddbMock.on(UpdateCommand).rejects(refused())

  expect(await run()).toBe(0)
})
