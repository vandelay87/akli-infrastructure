import { join } from 'node:path'
import { SHOULDER_HEIGHT } from '@akli-dev/paper-plane'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { mockClient } from 'aws-sdk-client-mock'
import { byName, terraformTable } from '../terraform-table'
import { createDynamoEntriesStore, ENTRIES_TABLE_SCHEMA } from './paper-plane-entries-dynamodb'

const PAPER_PLANE_TF = join(__dirname, '../../terraform/prod/paper_plane.tf')

describe('ENTRIES_TABLE_SCHEMA', () => {
  it("matches the entries table's key, attributes and indexes in Terraform", () => {
    const terraform = terraformTable(PAPER_PLANE_TF, 'paper_plane_entries')

    expect(terraform.indexes).toHaveLength(2)
    expect({
      hashKey: ENTRIES_TABLE_SCHEMA.hashKey,
      attributes: ENTRIES_TABLE_SCHEMA.attributes,
      indexes: Object.values(ENTRIES_TABLE_SCHEMA.indexes).sort(byName),
    }).toEqual({
      hashKey: terraform.hashKey,
      attributes: terraform.attributes,
      indexes: terraform.indexes.sort(byName),
    })
  })
})

describe('DynamoDB entries store', () => {
  const ddbMock = mockClient(DynamoDBDocumentClient)

  beforeEach(() => ddbMock.reset())
  afterAll(() => ddbMock.restore())

  const store = () =>
    createDynamoEntriesStore({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' })),
      tableName: 'paper-plane-entries',
      newEntryId: () => 'minted',
      shoulderHeight: SHOULDER_HEIGHT,
    })

  const silhouette = { wing: [] }
  const indexRow = (playerId: string, distance: number) => ({ board: 'all', playerId, distance, displayName: `Pilot ${playerId}`, silhouette })

  it('counts Entries further than a distance across every page of the count', async () => {
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({ Count: 7, LastEvaluatedKey: { playerId: 'x', board: 'all', distance: 80 } })
      .resolvesOnce({ Count: 2 })

    expect(await store().rankOf(50)).toBe(10)
    expect(ddbMock.commandCalls(QueryCommand)[1].args[0].input.ExclusiveStartKey).toEqual({ playerId: 'x', board: 'all', distance: 80 })
  })

  describe('leaderboardSlice', () => {
    it('asks again for Entry IDs DynamoDB left unprocessed', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [indexRow('a', 30), indexRow('b', 20)] })
      ddbMock
        .on(BatchGetCommand)
        .resolvesOnce({
          Responses: { 'paper-plane-entries': [{ playerId: 'a', entryId: 'entry-a' }] },
          UnprocessedKeys: { 'paper-plane-entries': { Keys: [{ playerId: 'b' }] } },
        })
        .resolvesOnce({ Responses: { 'paper-plane-entries': [{ playerId: 'b', entryId: 'entry-b' }] } })

      const rows = await store().leaderboardSlice(10)

      expect(rows.map((row) => row.entryId)).toEqual(['entry-a', 'entry-b'])
      expect(ddbMock.commandCalls(BatchGetCommand)[1].args[0].input.RequestItems?.['paper-plane-entries'].Keys).toEqual([{ playerId: 'b' }])
    })

    it('reads on past an Entry that has gone, so the slice is still full while Entries remain', async () => {
      const goneKey = { board: 'all', playerId: 'gone', distance: 20 }
      ddbMock
        .on(QueryCommand)
        .resolvesOnce({ Items: [indexRow('a', 30), indexRow('gone', 20)], LastEvaluatedKey: goneKey })
        .resolvesOnce({ Items: [indexRow('c', 10)], LastEvaluatedKey: { board: 'all', playerId: 'c', distance: 10 } })
      ddbMock
        .on(BatchGetCommand)
        .resolvesOnce({ Responses: { 'paper-plane-entries': [{ playerId: 'a', entryId: 'entry-a' }] } })
        .resolvesOnce({ Responses: { 'paper-plane-entries': [{ playerId: 'c', entryId: 'entry-c' }] } })
      ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} }))

      const rows = await store().leaderboardSlice(2)

      expect(rows.map((row) => row.entryId)).toEqual(['entry-a', 'entry-c'])
      expect(ddbMock.commandCalls(QueryCommand)[1].args[0].input).toMatchObject({ Limit: 1, ExclusiveStartKey: goneKey })
      expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(2)
    })

    it('gives an Entry stored before Entry IDs existed a new one, and leaves out an Entry that has gone', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [indexRow('old', 30), indexRow('gone', 20)] })
      ddbMock.on(BatchGetCommand).resolves({ Responses: { 'paper-plane-entries': [{ playerId: 'old' }] } })
      ddbMock.on(UpdateCommand, { Key: { playerId: 'old' } }).resolves({ Attributes: { entryId: 'minted' } })
      ddbMock
        .on(UpdateCommand, { Key: { playerId: 'gone' } })
        .rejects(new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} }))

      expect(await store().leaderboardSlice(10)).toEqual([{ playerId: 'old', entryId: 'minted', distance: 30, displayName: 'Pilot old', silhouette }])
    })
  })

  describe('getEntry', () => {
    it('gives an Entry stored before Entry IDs existed a new one', async () => {
      ddbMock.on(GetCommand).resolves({ Item: { playerId: 'old', board: 'all', distance: 30, throw: { angle: 10, power: 60, releaseHeight: 140 } } })
      ddbMock.on(UpdateCommand, { Key: { playerId: 'old' } }).resolves({ Attributes: { entryId: 'minted' } })

      expect((await store().getEntry('old'))?.entryId).toBe('minted')
    })

    it('finds no Entry when it goes before an Entry ID can be given', async () => {
      ddbMock.on(GetCommand).resolves({ Item: { playerId: 'gone', throw: { angle: 10, power: 60, releaseHeight: 140 } } })
      ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} }))

      expect(await store().getEntry('gone')).toBeUndefined()
    })

    it('keeps an Entry ID already stored without writing', async () => {
      ddbMock.on(GetCommand).resolves({ Item: { playerId: 'p', entryId: 'kept', throw: { angle: 10, power: 60, releaseHeight: 140 } } })

      expect((await store().getEntry('p'))?.entryId).toBe('kept')
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })
  })

  describe('reading an Entry stored before release heights existed', () => {
    const old = { playerId: 'old', entryId: 'kept', board: 'all', distance: 30, throw: { angle: 10, power: 60 }, updatedAt: '2026-01-01T00:00:00.000Z' }

    it('reads its throw as from the shoulder', async () => {
      ddbMock.on(GetCommand).resolves({ Item: old })

      expect((await store().getEntry('old'))?.throw).toEqual({ angle: 10, power: 60, releaseHeight: SHOULDER_HEIGHT })
    })

    it('reads its throw as from the shoulder when Rescore scans it', async () => {
      ddbMock.on(ScanCommand).resolves({ Items: [old] })

      const pages = []
      for await (const page of store().allEntries()) pages.push(page)

      expect(pages.flat()[0].throw).toEqual({ angle: 10, power: 60, releaseHeight: SHOULDER_HEIGHT })
    })
  })
})
