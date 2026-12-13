import { CALM_CONDITIONS, deriveSilhouette, SIMULATION_VERSION, simulateFlight } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { mockClient } from 'aws-sdk-client-mock'

const ddbMock = mockClient(DynamoDBDocumentClient)

process.env.TABLE_NAME = 'test-paper-plane-entries'

// Import handler after mock setup
import { handler } from '../../lambda/paper-plane-rescore'

type Item = Record<string, unknown>

// A rectangular half-wing: 100 mm out from the body, 80 mm chord.
const design = {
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

const thrown = { angle: 10, power: 60, releaseHeight: 140 }

function entry(playerId: string, overrides: Item = {}): Item {
  return {
    playerId,
    entryId: `entry-${playerId}`,
    board: 'all',
    displayName: `Pilot ${playerId}`,
    design,
    throw: thrown,
    distance: 1,
    silhouette: { wing: [] },
    simulationVersion: SIMULATION_VERSION - 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

/**
 * An in-memory entries table behind the mocked document client: scans come
 * back `pageSize` items at a time, and updates apply their SET values when
 * their `updatedAt` condition holds. `beforeUpdate` stands in for a player
 * writing to the table just before each rescore write lands.
 */
function fakeTable(items: Item[], { pageSize = 100, beforeUpdate = (_table: Map<string, Item>) => {} } = {}) {
  const table = new Map(items.map((item) => [item.playerId as string, structuredClone(item)]))
  const writes: string[] = []

  ddbMock.on(ScanCommand).callsFake((input: { ExclusiveStartKey?: { playerId: string } }) => {
    const keys = [...table.keys()].sort()
    const start = input.ExclusiveStartKey ? keys.indexOf(input.ExclusiveStartKey.playerId) + 1 : 0
    const page = keys.slice(start, start + pageSize)
    const more = start + pageSize < keys.length
    return {
      Items: page.map((key) => structuredClone(table.get(key))),
      ...(more ? { LastEvaluatedKey: { playerId: page[page.length - 1] } } : {}),
    }
  })

  ddbMock.on(GetCommand).callsFake((input: { Key: { playerId: string } }) => ({
    Item: structuredClone(table.get(input.Key.playerId)),
  }))

  ddbMock.on(UpdateCommand).callsFake((input: {
    Key: { playerId: string }
    ExpressionAttributeValues: Record<string, unknown>
  }) => {
    beforeUpdate(table)
    const { ':updatedAt': updatedAt, ...values } = input.ExpressionAttributeValues
    const stored = table.get(input.Key.playerId)
    if (!stored || stored.updatedAt !== updatedAt) {
      throw new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} })
    }
    for (const [name, value] of Object.entries(values)) stored[name.slice(1)] = structuredClone(value)
    writes.push(input.Key.playerId)
    return {}
  })

  return { table, writes }
}

beforeEach(() => {
  ddbMock.reset()
})

describe('paper-plane rescore', () => {
  it('re-flies an entry under the current physics and rewrites its distance, silhouette and simulation version', async () => {
    const { table } = fakeTable([entry('a')])

    await handler()

    const rescored = table.get('a')
    expect(rescored?.distance).toBe(simulateFlight(design, thrown, CALM_CONDITIONS).distance)
    expect(rescored?.silhouette).toEqual(deriveSilhouette(design))
    expect(rescored?.simulationVersion).toBe(SIMULATION_VERSION)
  })

  it('is idempotent: a second run leaves the table as the first left it, writing nothing', async () => {
    const { table, writes } = fakeTable([
      entry('a'),
      entry('b', { throw: { angle: 20, power: 90, releaseHeight: 180 } }),
      entry('c', { simulationVersion: SIMULATION_VERSION }),
    ])

    await handler()
    const afterFirst = structuredClone([...table.entries()])
    writes.length = 0

    await handler()

    expect([...table.entries()]).toEqual(afterFirst)
    expect(writes).toEqual([])
  })

  it('rescores every entry when there are more than one scan page holds', async () => {
    const playerIds = Array.from({ length: 25 }, (_, i) => `p${String(i).padStart(2, '0')}`)
    const { table } = fakeTable(playerIds.map((id) => entry(id)), { pageSize: 10 })

    await handler()

    expect([...table.values()].map((item) => item.simulationVersion)).toEqual(playerIds.map(() => SIMULATION_VERSION))
  })

  it('re-reads and still rescores an entry the player renamed after it was scanned', async () => {
    let renamed = false
    const { table } = fakeTable([entry('a')], {
      beforeUpdate: (rows) => {
        if (renamed) return
        renamed = true
        Object.assign(rows.get('a')!, { displayName: 'Renamed', updatedAt: '2026-06-01T00:00:00.000Z' })
      },
    })

    await handler()

    expect(table.get('a')).toMatchObject({
      displayName: 'Renamed',
      distance: simulateFlight(design, thrown, CALM_CONDITIONS).distance,
      simulationVersion: SIMULATION_VERSION,
    })
  })
})
