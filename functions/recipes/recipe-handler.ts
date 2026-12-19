import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { S3Client } from '@aws-sdk/client-s3'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { isValidSlug } from './recipe-image'
import type { Recipe } from './recipe-persistence'
import { createDynamoRecipePersistence } from './recipe-persistence-dynamodb'
import { createRecipeStore, type RecipeStore } from './recipe-store'

const s3Client = new S3Client({})

const IMAGE_BUCKET_NAME = process.env.IMAGE_BUCKET_NAME ?? ''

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

function recipeBody({ uploadsLapseAt: _uploadsLapseAt, ...recipe }: Recipe): Record<string, unknown> {
  return recipe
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
      client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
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
      return await handleUpdateRecipe(store, event)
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

  return json(200, recipeBody(result.recipe))
}

async function handleGetBySlug(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const slug = event.pathParameters?.slug
  if (!slug) return json(400, { error: 'slug is required' })

  const result = await store.getPublishedBySlug(slug)
  if (result.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  return json(200, recipeBody(result.recipe))
}

async function handleListUserRecipes(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })

  return json(200, (await store.listByAuthor(payload.sub)).map(recipeBody))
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

async function handleUpdateRecipe(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const existing = await store.getById(id)
  if (existing.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  if (!isOwnerOrAdmin(existing.recipe.authorId as string, payload.sub, event)) {
    return json(403, { error: 'Forbidden' })
  }

  const body = JSON.parse(event.body ?? '{}') as Record<string, unknown>
  const result = await store.patch(id, body)
  switch (result.outcome) {
    case 'ok':
      return json(200, recipeBody(result.recipe))
    case 'not_found':
      return json(404, { error: 'Recipe not found' })
    case 'invalid_field':
      return json(400, { error: result.code, field: result.field })
    case 'slug_taken':
      return json(409, { error: 'slug_taken', message: `Slug "${body.slug as string}" is already in use.` })
    case 'slug_locked':
      return json(409, SLUG_LOCKED_RESPONSE)
    case 'conflict':
      return json(409, { error: 'conflict', message: 'Recipe was modified by another request. Please retry.' })
  }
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

  return json(200, recipeBody(result.recipe))
}

async function handleUnpublish(store: RecipeStore, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const payload = decodeJwt(event)
  if (!payload) return json(401, { error: 'Unauthorised' })
  if (!isAdmin(event)) return json(403, { error: 'Forbidden' })

  const id = event.pathParameters?.id
  if (!id) return json(400, { error: 'id is required' })

  const result = await store.unpublish(id)
  if (result.outcome === 'not_found') return json(404, { error: 'Recipe not found' })

  return json(200, recipeBody(result.recipe))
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
