import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { mockClient } from 'aws-sdk-client-mock'
import { moderate } from '../../scripts/paper-plane-moderate'

const ddbMock = mockClient(DynamoDBDocumentClient)

const NOW = '2026-12-01T12:00:00.000Z'
const run = (...args: string[]) => moderate(args, () => NOW)

/**
 * An in-memory entries table behind the mocked document client. Deletes and
 * updates honour their `attribute_exists(playerId)` condition.
 */
function fakeTable(items: Record<string, unknown>[]) {
  const table = new Map(items.map((item) => [item.playerId as string, { ...item }]))
  const missing = () => new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} })

  ddbMock.on(DeleteCommand).callsFake((input: { TableName: string; Key: { playerId: string } }) => {
    expect(input.TableName).toBe('paper-plane-entries')
    const old = table.get(input.Key.playerId)
    if (!old) throw missing()
    table.delete(input.Key.playerId)
    return { Attributes: old }
  })

  ddbMock.on(UpdateCommand).callsFake((input: {
    TableName: string
    Key: { playerId: string }
    ExpressionAttributeValues: Record<string, unknown>
  }) => {
    expect(input.TableName).toBe('paper-plane-entries')
    const stored = table.get(input.Key.playerId)
    if (!stored) throw missing()
    stored.displayName = input.ExpressionAttributeValues[':displayName']
    stored.updatedAt = input.ExpressionAttributeValues[':now']
    return {}
  })

  return table
}

const entry = (playerId: string, displayName: string, distance: number) => ({
  playerId,
  entryId: `entry-${playerId}`,
  board: 'all',
  displayName,
  distance,
  updatedAt: '2026-01-01T00:00:00.000Z',
})

beforeEach(() => {
  ddbMock.reset()
})

describe('delete', () => {
  it('removes the entry of the given player and says whose it was', async () => {
    const table = fakeTable([entry('p1', 'Rude Name', 42.5), entry('p2', 'Ace', 30)])

    const result = await run('delete', 'p1')

    expect(result.code).toBe(0)
    expect(result.message).toContain('Rude Name')
    expect(result.message).toContain('42.5')
    expect([...table.keys()]).toEqual(['p2'])
  })

  it('fails and changes nothing when the player has no entry', async () => {
    const table = fakeTable([entry('p2', 'Ace', 30)])

    const result = await run('delete', 'nobody')

    expect(result.code).toBe(1)
    expect(result.message).toContain('nobody')
    expect([...table.keys()]).toEqual(['p2'])
  })
})

describe('rename', () => {
  it('sets the display name the way the API stores it, trimmed, and stamps the update', async () => {
    const table = fakeTable([entry('p1', 'Rude Name', 42.5)])

    const result = await run('rename', 'p1', '  Pilot', 'One  ')

    expect(result.code).toBe(0)
    expect(result.message).toContain('Pilot One')
    expect(table.get('p1')).toMatchObject({ displayName: 'Pilot One', updatedAt: NOW, distance: 42.5 })
  })

  it.each([
    ['too short', ['Al'], 'at least 3'],
    ['blocked', ['sh1t', 'head'], 'not allowed'],
    ['invalid characters', ['Pilot!'], 'letters, numbers'],
    ['missing', [], 'Choose a display name'],
  ])('refuses a name the API would refuse (%s) and changes nothing', async (_why, words, problem) => {
    const table = fakeTable([entry('p1', 'Rude Name', 42.5)])

    const result = await run('rename', 'p1', ...words)

    expect(result.code).toBe(1)
    expect(result.message).toContain(problem)
    expect(table.get('p1')).toMatchObject({ displayName: 'Rude Name' })
  })

  it('fails when the player has no entry', async () => {
    fakeTable([])

    const result = await run('rename', 'nobody', 'Pilot One')

    expect(result.code).toBe(1)
    expect(result.message).toContain('nobody')
  })
})

describe('usage', () => {
  it.each([
    ['no command', []],
    ['an unknown command', ['remove', 'p1']],
    ['delete without a player ID', ['delete']],
    ['rename without a player ID', ['rename']],
    ['delete with extra arguments', ['delete', 'p1', 'p2']],
  ])('prints usage and changes nothing given %s', async (_why, args) => {
    const table = fakeTable([entry('p1', 'Rude Name', 42.5)])

    const result = await run(...args)

    expect(result.code).toBe(2)
    expect(result.message).toContain('Usage')
    expect(table.get('p1')).toMatchObject({ displayName: 'Rude Name' })
    expect(ddbMock.calls()).toHaveLength(0)
  })
})
