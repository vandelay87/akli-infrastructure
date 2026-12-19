import { DeleteObjectsCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3'
import {
  DeleteCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb'
import { processedPrefix, uploadPrefix } from './recipe-image'
import {
  recipeFromRow,
  tagsOf,
  type Precondition,
  type Recipe,
  type RecipePersistence,
  type RecipeRow,
} from './recipe-persistence'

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

interface Condition {
  readonly ConditionExpression: string
  readonly ExpressionAttributeNames: Record<string, string>
  readonly ExpressionAttributeValues?: Record<string, unknown>
}

function conditionFor(precondition: Precondition): Condition {
  switch (precondition.kind) {
    case 'absent':
      return { ConditionExpression: 'attribute_not_exists(#cId)', ExpressionAttributeNames: { '#cId': 'id' } }
    case 'live':
      return {
        ConditionExpression: 'attribute_exists(#cId) AND (attribute_not_exists(#cTtl) OR #cTtl > :cNow)',
        ExpressionAttributeNames: { '#cId': 'id', '#cTtl': 'ttl' },
        ExpressionAttributeValues: { ':cNow': precondition.nowSeconds },
      }
    case 'expired_draft':
      return {
        ConditionExpression: '#cStatus = :cDraft AND #cTtl <= :cNow',
        ExpressionAttributeNames: { '#cStatus': 'status', '#cTtl': 'ttl' },
        ExpressionAttributeValues: { ':cDraft': 'draft', ':cNow': precondition.nowSeconds },
      }
  }
}

const isConditionFailure = (error: unknown): boolean => (error as { name?: string }).name === 'ConditionalCheckFailedException'

export interface DynamoRecipePersistenceConfig {
  readonly client: DynamoDBDocumentClient
  readonly s3: S3Client
  readonly tableName: string
  readonly bucketName: string
  readonly pageSize?: number
}

export function createDynamoRecipePersistence({ client, s3, tableName, bucketName, pageSize }: DynamoRecipePersistenceConfig): RecipePersistence {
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

  const queryIndex = (index: TableIndex, value: string, options: Pick<QueryCommandInput, 'ScanIndexForward'> & { tagsOnly?: boolean } = {}) =>
    queryAll({
      IndexName: index.name,
      KeyConditionExpression: '#key = :value',
      ExpressionAttributeNames: { '#key': index.hashKey, ...(options.tagsOnly ? { '#tags': 'tags' } : {}) },
      ExpressionAttributeValues: { ':value': value },
      ScanIndexForward: options.ScanIndexForward,
      ...(options.tagsOnly ? { ProjectionExpression: '#tags' } : {}),
    })

  return {
    getById,

    async findBySlug(slug) {
      const keys = await queryIndex(indexes.slug, slug)
      const holders = await Promise.all(keys.map((key) => getById(key.id as string)))
      return holders.filter((recipe): recipe is Recipe => recipe !== undefined)
    },

    async queryByStatus(status) {
      return (await queryIndex(indexes.status, status, { ScanIndexForward: false })).map(recipeFromRow)
    },

    async queryByAuthor(authorId) {
      return (await queryIndex(indexes.author, authorId, { ScanIndexForward: false })).map(recipeFromRow)
    },

    async publishedTags() {
      const rows = await queryIndex(indexes.status, 'published', { tagsOnly: true })
      return rows.map((row) => tagsOf(row.tags))
    },

    async commit(id, { set, remove = [] }, precondition) {
      const condition = conditionFor(precondition)
      const setNames = Object.keys(set).filter((attribute) => attribute !== 'id')
      const clauses = [
        setNames.length > 0 ? `SET ${setNames.map((_, index) => `#s${index} = :s${index}`).join(', ')}` : '',
        remove.length > 0 ? `REMOVE ${remove.map((_, index) => `#r${index}`).join(', ')}` : '',
      ]
      try {
        const result = await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { id },
            UpdateExpression: clauses.filter(Boolean).join(' '),
            ConditionExpression: condition.ConditionExpression,
            ExpressionAttributeNames: {
              ...condition.ExpressionAttributeNames,
              ...Object.fromEntries(setNames.map((attribute, index) => [`#s${index}`, attribute])),
              ...Object.fromEntries(remove.map((attribute, index) => [`#r${index}`, attribute])),
            },
            ExpressionAttributeValues: {
              ...condition.ExpressionAttributeValues,
              ...Object.fromEntries(setNames.map((attribute, index) => [`:s${index}`, set[attribute]])),
            },
            ReturnValues: 'ALL_NEW',
          }),
        )
        return { committed: true, recipe: recipeFromRow(result.Attributes as RecipeRow) }
      } catch (error) {
        if (isConditionFailure(error)) return { committed: false }
        throw error
      }
    },

    async deleteRow(id, precondition) {
      try {
        await client.send(new DeleteCommand({ TableName: tableName, Key: { id }, ...conditionFor(precondition) }))
        return true
      } catch (error) {
        if (isConditionFailure(error)) return false
        throw error
      }
    },

    async removeImagesOf(slug) {
      for (const prefix of [processedPrefix(slug), uploadPrefix(slug)]) {
        let token: string | undefined
        do {
          const page = await s3.send(new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix, ContinuationToken: token }))
          const objects = (page.Contents ?? []).map(({ Key }) => ({ Key }))
          if (objects.length > 0) {
            const result = await s3.send(new DeleteObjectsCommand({ Bucket: bucketName, Delete: { Objects: objects } }))
            if (result.Errors?.length) console.error('Partial S3 delete failure while removing recipe images', result.Errors)
          }
          token = page.NextContinuationToken
        } while (token)
      }
    },
  }
}
