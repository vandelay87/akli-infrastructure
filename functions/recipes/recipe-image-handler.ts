import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { S3Client } from '@aws-sdk/client-s3'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { Body, HttpResult, Routes } from '../http-handler'
import { createHttpHandler, error, json, missingFields } from '../http-handler'
import { isValidStepId, type Slot } from './recipe-image'
import { createDynamoRecipePersistence } from './recipe-persistence-dynamodb'
import { createRecipeStore, type RecipeStore } from './recipe-store'

function slotOf({ imageType, stepId }: Body): Slot | HttpResult {
  if (imageType === 'cover') return { kind: 'cover' }
  const missing = missingFields({ stepId }, ['stepId'])
  if (missing) return missing
  if (typeof stepId !== 'string' || !isValidStepId(stepId)) return error(400, 'invalid-step-id', 'The stepId must be a UUID.')
  return { kind: 'step', stepId }
}

export function createRecipeImageRoutes(store: RecipeStore): Routes {
  return {
    'POST /recipes/images/upload-url': {
      auth: true,
      run: async ({ body }) => {
        const missing = missingFields(body, ['recipeId', 'imageType'])
        if (missing) return missing

        const slot = slotOf(body)
        if (!('kind' in slot)) return slot

        const result = await store.startImageUpload(String(body.recipeId), slot)
        switch (result.outcome) {
          case 'ok':
            return json(200, { uploadUrl: result.uploadUrl })
          case 'not_found':
            return error(404, 'recipe-not-found', 'There is no such recipe.')
          case 'step_not_found':
            return error(404, 'step-not-found', 'The recipe has no step with this stepId.')
          case 'conflict':
            return error(409, 'conflict', 'Recipe was modified by another request. Please retry.')
        }
      },
    },
  }
}

export const createRecipeImageHandler = (store: RecipeStore) => createHttpHandler(createRecipeImageRoutes(store))

export const routes = createRecipeImageRoutes(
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

export const handler = createHttpHandler(routes)
