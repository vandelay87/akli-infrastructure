import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { S3Client, DeleteObjectsCommand } from '@aws-sdk/client-s3'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import {
  isValidSlug,
  isValidStepId,
  processedKey,
  variantKeys,
  coverImageOf,
  stepImageOf,
  type RecipeImage,
} from './recipe-image'
import { recipeFromRow, type Recipe, type RecipeStatus } from './recipe-persistence'
import { createDynamoRecipePersistence } from './recipe-persistence-dynamodb'
import { createRecipeStore, DRAFT_EXPIRY_SECONDS, type RecipeStore } from './recipe-store'
import { docClient, getRecipeById, queryRecipeIdsBySlug, updateRecipe } from './recipe-table'

const s3Client = new S3Client({})

const IMAGE_BUCKET_NAME = process.env.IMAGE_BUCKET_NAME ?? ''

const DRAFT: RecipeStatus = 'draft'

interface JwtPayload {
  readonly sub: string
  readonly email?: string
  readonly name?: string
  readonly 'cognito:groups'?: readonly string[]
}

function json(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function decodeJwt(event: APIGatewayProxyEventV2): JwtPayload | undefined {
  const authHeader = event.headers.authorization
  if (!authHeader) return undefined

  const token = authHeader.replace(/^bearer\s+/i, '')
  if (!token) return undefined

  try {
    const parts = token.split('.')
    if (parts.length < 2) return undefined
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as JwtPayload
  } catch {
    return undefined
  }
}

function isAdmin(event: APIGatewayProxyEventV2): boolean {
  const payload = decodeJwt(event)
  if (!payload) return false
  const groups = payload['cognito:groups']
  return Array.isArray(groups) && groups.includes('admin')
}

const SLUG_LOCKED_RESPONSE = {
  error: 'slug_locked',
  message: 'Cannot change slug after images have been uploaded. Delete uploaded images first.',
} as const

export async function slugExists(slug: string, excludeId?: string): Promise<boolean> {
  const ids = await queryRecipeIdsBySlug(slug)
  if (ids.length === 0) return false
  if (excludeId) return ids.some((id) => id !== excludeId)
  return true
}

function imageStatusOf(item: Record<string, unknown>): Record<string, number> {
  return (item.imageStatus as Record<string, number> | undefined) ?? {}
}

function slugOf(item: Record<string, unknown>): string | undefined {
  return typeof item.slug === 'string' ? item.slug : undefined
}

function lightweightRecipe(recipe: Recipe): Record<string, unknown> {
  return {
    id: recipe.id,
    title: recipe.title,
    slug: recipe.slug,
    coverImage: recipe.coverImage,
    tags: recipe.tags,
    prepTime: recipe.prepTime,
    cookTime: recipe.cookTime,
    servings: recipe.servings,
    createdAt: recipe.createdAt,
  }
}

function lightweightAdminRecipe(recipe: Recipe): Record<string, unknown> {
  return { ...lightweightRecipe(recipe), status: recipe.status, updatedAt: recipe.updatedAt }
}

export function createRecipeHandler(store: RecipeStore) {
  return async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    try {
      return await route(store, event)
    } catch {
      return json(500, { error: 'Internal server error' })
    }
  }
}

export const handler = createRecipeHandler(
  createRecipeStore({
    persistence: createDynamoRecipePersistence({
      client: docClient,
      s3: s3Client,
      tableName: process.env.TABLE_NAME ?? '',
      bucketName: IMAGE_BUCKET_NAME,
    }),
    clock: () => new Date(),
  }),
)

async function route(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  switch (event.routeKey) {
    case 'GET /recipes/tags':
      return json(200, await store.tagCounts())
    case 'GET /recipes':
      return json(200, (await store.listPublished()).map(lightweightRecipe))
    case 'GET /recipes/admin':
      return await handleListForAdmin(store, event)
    case 'GET /recipes/admin/{id}':
      return await handleGetAdminRecipeById(store, event)
    case 'GET /recipes/{slug}':
      return await handleGetBySlug(store, event)
    case 'GET /me/recipes':
      return await handleListUserRecipes(store, event)
    case 'POST /recipes/drafts':
      return await handleCreateDraft(store, event)
    case 'PATCH /recipes/{id}':
      return await handleUpdateRecipe(event)
    case 'PATCH /recipes/{id}/publish':
      return await handlePublish(store, event)
    case 'PATCH /recipes/{id}/unpublish':
      return await handleUnpublish(store, event)
    case 'DELETE /recipes/{id}':
      return await handleDeleteRecipe(store, event)
    default:
      return json(404, { error: 'Not found' })
  }
}

async function handleListForAdmin(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  if (!decodeJwt(event)) return json(401, { error: 'Unauthorised' })
  if (!isAdmin(event)) return json(403, { error: 'Forbidden' })

  return json(200, (await store.listForAdmin()).map(lightweightAdminRecipe))
}

async function handleGetAdminRecipeById(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  if (!decodeJwt(event)) return json(401, { error: 'Unauthorised' })
  if (!isAdmin(event)) return json(403, { error: 'Forbidden' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const result = await store.getById(id)
  if (result.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  return json(200, result.recipe)
}

async function handleGetBySlug(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const slug = event.pathParameters?.slug
  if (!slug) return json(400, { error: 'slug is required' })

  const result = await store.getPublishedBySlug(slug)
  if (result.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  return json(200, result.recipe)
}

async function handleListUserRecipes(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })

  return json(200, await store.listByAuthor(payload.sub))
}

async function handleCreateDraft(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })
  if (!isAdmin(event)) return json(403, { error: 'Forbidden' })

  const input = JSON.parse(event.body ?? '{}') as { slug?: unknown }
  const slug = typeof input.slug === 'string' ? input.slug : undefined
  if (slug !== undefined && !isValidSlug(slug)) return json(400, { error: 'invalid_slug' })

  const result = await store.create({ slug, author: { id: payload.sub, name: payload.name ?? payload.email ?? '' } })
  if (result.outcome === 'slug_taken') return json(409, { error: 'slug_taken', message: `Slug "${slug}" is already in use.` })

  return json(201, { id: result.recipe.id, slug: result.recipe.slug })
}

function droppedImages(oldItem: Record<string, unknown>, updates: Record<string, unknown>): RecipeImage[] {
  const slug = slugOf(oldItem)
  if (!slug) return []
  const dropped: RecipeImage[] = []

  if ('coverImage' in updates) {
    const newCover = updates.coverImage
    const coverRemoved = newCover === null || newCover === undefined
    if (coverRemoved) {
      dropped.push(coverImageOf(slug))
    }
  }

  if ('steps' in updates && Array.isArray(updates.steps)) {
    const newStepIds = new Set(
      (updates.steps as Array<{ stepId?: unknown }>).flatMap((s) =>
        typeof s.stepId === 'string' ? [s.stepId] : [],
      ),
    )
    const oldSteps = (Array.isArray(oldItem.steps) ? oldItem.steps : []) as Array<{ stepId?: unknown }>
    for (const oldStep of oldSteps) {
      const oldStepId = typeof oldStep.stepId === 'string' ? oldStep.stepId : undefined
      if (!oldStepId || newStepIds.has(oldStepId)) continue
      dropped.push(stepImageOf(slug, oldStepId))
    }
  }

  return dropped
}

function stripProcessedAtFromBody(updates: Record<string, unknown>): void {
  const coverImage = updates.coverImage
  if (coverImage && typeof coverImage === 'object' && !Array.isArray(coverImage)) {
    delete (coverImage as Record<string, unknown>).processedAt
  }

  const steps = updates.steps
  if (Array.isArray(steps)) {
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue
      const image = (step as { image?: unknown }).image
      if (image && typeof image === 'object' && !Array.isArray(image)) {
        delete (image as Record<string, unknown>).processedAt
      }
    }
  }
}

async function handleUpdateRecipe(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const existing = await getRecipeById(id)
  if (!existing) return json(404, { error: 'Recipe not found' })

  if (!isOwnerOrAdmin(existing.authorId as string, payload.sub, event)) {
    return json(403, { error: 'Forbidden' })
  }

  const updates = JSON.parse(event.body ?? '{}') as Record<string, unknown>
  delete updates.id
  delete updates.authorId
  delete updates.createdAt
  delete updates.status
  delete updates.ttl
  stripProcessedAtFromBody(updates)

  if ('steps' in updates && Array.isArray(updates.steps)) {
    const seenStepIds = new Set<string>()
    for (const step of updates.steps as Array<Record<string, unknown>>) {
      const stepId = step.stepId
      if (typeof stepId !== 'string' || !isValidStepId(stepId)) {
        return json(400, { error: 'invalid_stepId' })
      }
      if (seenStepIds.has(stepId)) {
        return json(400, { error: 'duplicate_stepId' })
      }
      seenStepIds.add(stepId)
    }
  }

  const requestedSlug = typeof updates.slug === 'string' ? updates.slug : undefined
  const slugChanging = requestedSlug !== undefined && requestedSlug !== existing.slug

  if (slugChanging) {
    if (!isValidSlug(requestedSlug)) return json(400, { error: 'invalid_slug' })

    if (Object.keys(imageStatusOf(existing)).length > 0) {
      return json(409, SLUG_LOCKED_RESPONSE)
    }

    if (await slugExists(requestedSlug, id)) {
      return json(409, { error: 'slug_taken', message: `Slug "${requestedSlug}" is already in use.` })
    }
  } else {
    delete updates.slug
  }

  const now = new Date().toISOString()
  const setParts: string[] = []
  const expressionNames: Record<string, string> = {}
  const expressionValues: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(updates)) {
    const attrName = `#${key}`
    const attrValue = `:${key}`
    setParts.push(`${attrName} = ${attrValue}`)
    expressionNames[attrName] = key
    expressionValues[attrValue] = value
  }

  setParts.push('#updatedAt = :updatedAt')
  expressionNames['#updatedAt'] = 'updatedAt'
  expressionValues[':updatedAt'] = now

  const isDraft = existing.status === DRAFT
  const refreshedTtl = Math.floor(Date.now() / 1000) + DRAFT_EXPIRY_SECONDS
  if (isDraft) {
    setParts.push('#ttl = :ttl')
    expressionNames['#ttl'] = 'ttl'
    expressionValues[':ttl'] = refreshedTtl
  }

  const removeParts: string[] = []
  droppedImages(existing, updates).forEach((image, index) => {
    const placeholder = `#droppedImageKey${index}`
    removeParts.push(`imageStatus.${placeholder}`)
    expressionNames[placeholder] = processedKey(image)
  })

  const updateExpression = removeParts.length > 0
    ? `SET ${setParts.join(', ')} REMOVE ${removeParts.join(', ')}`
    : `SET ${setParts.join(', ')}`

  const conditionExpression = slugChanging
    ? 'attribute_exists(id) AND (attribute_not_exists(imageStatus) OR size(imageStatus) = :zero) AND slug = :expectedOldSlug'
    : undefined

  if (slugChanging) {
    expressionValues[':zero'] = 0
    expressionValues[':expectedOldSlug'] = existing.slug
  }

  let updateResult
  try {
    updateResult = await updateRecipe({
      Key: { id },
      UpdateExpression: updateExpression,
      ExpressionAttributeNames: expressionNames,
      ExpressionAttributeValues: expressionValues,
      ConditionExpression: conditionExpression,
      ReturnValues: 'ALL_OLD',
      ReturnValuesOnConditionCheckFailure: slugChanging ? 'ALL_OLD' : undefined,
    })
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException || (err as { name?: string }).name === 'ConditionalCheckFailedException') {
      // The CCFE carries the atomic snapshot under err.Item, but lib-dynamodb only
      // unmarshalls success outputs — a thrown exception's Item stays in raw
      // AttributeValue form, so unmarshall it before reading imageStatus.
      const marshalled = (err as ConditionalCheckFailedException).Item
      const current: Record<string, unknown> | undefined = marshalled ? unmarshall(marshalled) : undefined
      if (current && Object.keys(imageStatusOf(current)).length > 0) {
        return json(409, SLUG_LOCKED_RESPONSE)
      }
      return json(409, { error: 'conflict', message: 'Recipe was modified by another request. Please retry.' })
    }
    throw err
  }

  const atomicOld = updateResult.Attributes as Record<string, unknown>

  const keysToDelete = droppedImages(atomicOld, updates).flatMap((image) => Object.values(variantKeys(image)))
  if (keysToDelete.length > 0) {
    const deleteResult = await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: IMAGE_BUCKET_NAME,
        Delete: { Objects: keysToDelete.map((Key) => ({ Key })) },
      }),
    )
    if (deleteResult.Errors && deleteResult.Errors.length > 0) {
      console.error('Partial S3 delete failure during recipe image swap', deleteResult.Errors)
    }
  }

  const newItem: Record<string, unknown> = {
    ...atomicOld,
    ...updates,
    updatedAt: now,
    ...(isDraft ? { ttl: refreshedTtl } : {}),
  }

  return json(200, recipeFromRow(newItem))
}

async function handlePublish(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })
  if (!isAdmin(event)) return json(403, { error: 'Forbidden' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const result = await store.publish(id)
  if (result.outcome === 'not_found') return json(404, { error: 'Recipe not found' })
  if (result.outcome === 'invalid') return json(400, { errors: result.errors })

  return json(200, result.recipe)
}

async function handleUnpublish(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })
  if (!isAdmin(event)) return json(403, { error: 'Forbidden' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const result = await store.unpublish(id)
  if (result.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  return json(200, result.recipe)
}

async function handleDeleteRecipe(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const existing = await store.getById(id)
  if (existing.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  if (!isOwnerOrAdmin(existing.recipe.authorId as string, payload.sub, event)) {
    return json(403, { error: 'Forbidden' })
  }

  if ((await store.delete(id)).outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  return json(200, { message: 'Recipe deleted successfully' })
}

function isOwnerOrAdmin(authorId: string, currentUserId: string, event: APIGatewayProxyEventV2): boolean {
  if (authorId === currentUserId) return true
  return isAdmin(event)
}
