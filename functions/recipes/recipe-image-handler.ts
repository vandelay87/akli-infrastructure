import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { S3Client } from '@aws-sdk/client-s3'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { isValidStepId, type Slot } from './recipe-image'
import { createDynamoRecipePersistence } from './recipe-persistence-dynamodb'
import { createRecipeStore, type RecipeStore } from './recipe-store'

function json(statusCode: number, body: Record<string, unknown>): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function decodeToken(event: APIGatewayProxyEventV2): Record<string, unknown> | undefined {
  const authHeader = event.headers.authorization
  if (!authHeader) return undefined

  const token = authHeader.replace(/^bearer\s+/i, '')
  if (!token) return undefined

  try {
    const parts = token.split('.')
    if (parts.length < 2) return undefined
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as Record<string, unknown>
  } catch {
    return undefined
  }
}

interface UploadUrlBody {
  readonly recipeId?: string
  readonly imageType?: string
  readonly stepId?: string
}

export function createRecipeImageHandler(store: RecipeStore) {
  return async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    try {
      switch (event.routeKey) {
        case 'POST /recipes/images/upload-url':
          return await handleUploadUrl(store, event)
        default:
          return json(404, { error: 'Not found' })
      }
    } catch {
      return json(500, { error: 'Internal server error' })
    }
  }
}

export const handler = createRecipeImageHandler(
  createRecipeStore({
    persistence: createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
      s3: new S3Client({}),
      tableName: process.env.TABLE_NAME ?? '',
      bucketName: process.env.IMAGE_BUCKET_NAME ?? '',
    }),
    clock: () => new Date(),
  }),
)

async function handleUploadUrl(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeToken(event)
  if (!payload) return json(401, { error: 'Unauthorised' })

  const { recipeId, imageType, stepId } = JSON.parse(event.body ?? '{}') as UploadUrlBody
  if (!recipeId || !imageType) return json(400, { error: 'recipeId and imageType are required' })

  let slot: Slot
  if (imageType === 'cover') {
    slot = { kind: 'cover' }
  } else {
    if (!stepId) return json(400, { error: 'stepId is required for step images' })
    if (!isValidStepId(stepId)) return json(400, { error: 'invalid_stepId' })
    slot = { kind: 'step', stepId }
  }

  const result = await store.startImageUpload(recipeId, slot)
  switch (result.outcome) {
    case 'ok':
      return json(200, { uploadUrl: result.uploadUrl })
    case 'not_found':
      return json(404, { error: 'Recipe not found' })
    case 'step_not_found':
      return json(404, { error: 'step_not_found' })
    case 'conflict':
      return json(409, { error: 'conflict', message: 'Recipe was modified by another request. Please retry.' })
  }
}
