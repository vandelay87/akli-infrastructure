import { GetCommand, QueryCommand, type DynamoDBDocumentClient, type QueryCommandInput } from '@aws-sdk/lib-dynamodb'
import { recipeFromRow, tagsOf, type Recipe, type RecipePersistence, type RecipeRow } from './recipe-persistence'

export interface TableIndex {
  readonly name: string
  readonly hashKey: string
  readonly rangeKey?: string
  readonly projection: 'ALL' | 'KEYS_ONLY'
}

export const RECIPES_TABLE_SCHEMA = {
  hashKey: 'id',
  indexes: {
    status: { name: 'status-createdAt-index', hashKey: 'status', rangeKey: 'createdAt', projection: 'ALL' },
    author: { name: 'authorId-createdAt-index', hashKey: 'authorId', rangeKey: 'createdAt', projection: 'ALL' },
    slug: { name: 'slug-index', hashKey: 'slug', projection: 'KEYS_ONLY' },
  },
} as const satisfies { hashKey: string; indexes: Record<string, TableIndex> }

const { indexes } = RECIPES_TABLE_SCHEMA

export interface DynamoRecipePersistenceConfig {
  readonly client: DynamoDBDocumentClient
  readonly tableName: string
  readonly pageSize?: number
}

export function createDynamoRecipePersistence({ client, tableName, pageSize }: DynamoRecipePersistenceConfig): RecipePersistence {
  async function queryAll(input: Omit<QueryCommandInput, 'TableName' | 'ExclusiveStartKey' | 'Limit'>): Promise<RecipeRow[]> {
    const rows: RecipeRow[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await client.send(
        new QueryCommand({ ...input, TableName: tableName, Limit: pageSize, ExclusiveStartKey: startKey }),
      )
      rows.push(...((page.Items ?? []) as RecipeRow[]))
      startKey = page.LastEvaluatedKey
    } while (startKey)
    return rows
  }

  async function getById(id: string): Promise<Recipe | undefined> {
    const result = await client.send(new GetCommand({ TableName: tableName, Key: { id }, ConsistentRead: true }))
    return result.Item ? recipeFromRow(result.Item) : undefined
  }

  const newestFirstBy = (index: TableIndex, value: string) =>
    queryAll({
      IndexName: index.name,
      KeyConditionExpression: '#key = :value',
      ExpressionAttributeNames: { '#key': index.hashKey },
      ExpressionAttributeValues: { ':value': value },
      ScanIndexForward: false,
    })

  return {
    getById,

    async findBySlug(slug) {
      const keys = await queryAll({
        IndexName: indexes.slug.name,
        KeyConditionExpression: '#slug = :slug',
        ExpressionAttributeNames: { '#slug': indexes.slug.hashKey },
        ExpressionAttributeValues: { ':slug': slug },
      })
      const holders = await Promise.all(keys.map((key) => getById(key.id as string)))
      return holders.filter((recipe): recipe is Recipe => recipe !== undefined)
    },

    async queryByStatus(status) {
      return (await newestFirstBy(indexes.status, status)).map(recipeFromRow)
    },

    async queryByAuthor(authorId) {
      return (await newestFirstBy(indexes.author, authorId)).map(recipeFromRow)
    },

    async publishedTags() {
      const rows = await queryAll({
        IndexName: indexes.status.name,
        KeyConditionExpression: '#status = :status',
        ProjectionExpression: '#tags',
        ExpressionAttributeNames: { '#status': indexes.status.hashKey, '#tags': 'tags' },
        ExpressionAttributeValues: { ':status': 'published' },
      })
      return rows.map((row) => tagsOf(row.tags))
    },
  }
}
