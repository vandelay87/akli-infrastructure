import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { createRecipeImageHandler } from './recipe-image-handler'
import type { RecipeRow } from './recipe-persistence'
import { createInMemoryRecipePersistence } from './recipe-persistence-memory'
import { createRecipeStore, UPLOAD_WINDOW_SECONDS, type RecipeStore } from './recipe-store'

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.fake-signature`
}

const contributorToken = fakeJwt({ 'cognito:groups': ['contributor'], sub: 'contributor-user-id', email: 'contributor@example.com', name: 'Test Contributor' })

const NOW = new Date('2026-12-19T12:00:00Z')
const NOW_SECONDS = NOW.getTime() / 1000
const RECIPE_ID = 'recipe-uuid-1'
const RECIPE_SLUG = 'beans-on-toast'
const STEP_ID_A = '9d904a59-e83f-43b8-9f40-fbdb3008974c'
const STEP_ID_B = 'b51ad2e3-2c3e-4b6e-9d3a-1f8e8b2a7c11'
const STEP_ID_NOT_IN_RECIPE = 'cccccccc-cccc-4ccc-bccc-cccccccccccc'

function recipeRow(overrides: Record<string, unknown> = {}): RecipeRow {
  return {
    id: RECIPE_ID,
    slug: RECIPE_SLUG,
    status: 'published',
    imageStatus: {},
    steps: [
      { stepId: STEP_ID_A, order: 1, text: 'Toast the bread.' },
      { stepId: STEP_ID_B, order: 2, text: 'Heat the beans.' },
    ],
    ...overrides,
  }
}

function setup(...rows: RecipeRow[]) {
  const store = createRecipeStore({ persistence: createInMemoryRecipePersistence(rows), clock: () => NOW })
  return { store, handler: createRecipeImageHandler(store) }
}

function makeEvent(overrides: Partial<APIGatewayProxyEventV2> = {}): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: 'POST /recipes/images/upload-url',
    rawPath: '/recipes/images/upload-url',
    rawQueryString: '',
    headers: { authorization: `Bearer ${contributorToken}` },
    isBase64Encoded: false,
    ...overrides,
  } as APIGatewayProxyEventV2
}

const uploadRequest = (body: Record<string, unknown>) => makeEvent({ body: JSON.stringify(body) })

const expectedUrl = (key: string) => `memory://${key}?expiresIn=${UPLOAD_WINDOW_SECONDS}`

async function requestUpload(handler: ReturnType<typeof createRecipeImageHandler>, body: Record<string, unknown>) {
  const result = await handler(uploadRequest(body))
  return { statusCode: result.statusCode, body: JSON.parse(result.body as string) as Record<string, unknown> }
}

describe('POST /recipes/images/upload-url', () => {
  it('returns 200 with only the upload URL for the cover', async () => {
    const { handler } = setup(recipeRow())

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'cover' })).toEqual({
      statusCode: 200,
      body: { uploadUrl: expectedUrl(`uploads/recipes/${RECIPE_SLUG}/cover`) },
    })
  })

  it('ignores a stray stepId on a cover request', async () => {
    const { handler } = setup(recipeRow())

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'cover', stepId: STEP_ID_A })).toEqual({
      statusCode: 200,
      body: { uploadUrl: expectedUrl(`uploads/recipes/${RECIPE_SLUG}/cover`) },
    })
  })

  it("returns the step image's upload URL", async () => {
    const { handler } = setup(recipeRow())

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'step', stepId: STEP_ID_A })).toEqual({
      statusCode: 200,
      body: { uploadUrl: expectedUrl(`uploads/recipes/${RECIPE_SLUG}/step-${STEP_ID_A}`) },
    })
  })

  it('holds the Slug Lock while the upload is in progress', async () => {
    const { handler, store } = setup(recipeRow())

    await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'cover' })

    expect(await store.patch(RECIPE_ID, { slug: 'beans-on-sourdough' })).toEqual({ outcome: 'slug_locked' })
  })

  it('returns 400 when a step upload arrives without a stepId', async () => {
    const { handler } = setup(recipeRow())

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'step' })).toEqual({
      statusCode: 400,
      body: { error: 'stepId is required for step images' },
    })
  })

  it.each([['not-a-uuid'], ['12345'], ['00000000-0000-0000-0000-000000000000']])('returns 400 invalid_stepId for %s', async (stepId) => {
    const { handler } = setup(recipeRow())

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'step', stepId })).toEqual({ statusCode: 400, body: { error: 'invalid_stepId' } })
  })

  it("returns 404 step_not_found for a step the recipe doesn't have", async () => {
    const { handler } = setup(recipeRow())

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: 'step', stepId: STEP_ID_NOT_IN_RECIPE })).toEqual({
      statusCode: 404,
      body: { error: 'step_not_found' },
    })
  })

  it.each<[string, RecipeRow[]]>([
    ['a missing recipe', []],
    ['an expired Draft', [recipeRow({ status: 'draft', ttl: NOW_SECONDS - 1 })]],
    ['a recipe with no slug', [recipeRow({ slug: undefined })]],
  ])('returns 404 for %s', async (_, rows) => {
    const { handler } = setup(...rows)

    for (const body of [
      { recipeId: RECIPE_ID, imageType: 'cover' },
      { recipeId: RECIPE_ID, imageType: 'step', stepId: STEP_ID_A },
    ]) {
      expect(await requestUpload(handler, body)).toEqual({ statusCode: 404, body: { error: 'Recipe not found' } })
    }
  })

  it('returns 409 conflict when the slug changes while the upload is being recorded', async () => {
    const store: RecipeStore = { ...setup().store, startImageUpload: async () => ({ outcome: 'conflict' }) }

    expect((await createRecipeImageHandler(store)(uploadRequest({ recipeId: RECIPE_ID, imageType: 'cover' }))).statusCode).toBe(409)
  })

  it('returns 401 without a bearer token', async () => {
    const { handler } = setup(recipeRow())

    const result = await handler(makeEvent({ headers: {}, body: JSON.stringify({ recipeId: RECIPE_ID, imageType: 'cover' }) }))

    expect(result.statusCode).toBe(401)
  })

  it.each([
    ['recipeId', { imageType: 'cover' }],
    ['imageType', { recipeId: RECIPE_ID }],
  ])('returns 400 without %s', async (_, body) => {
    const { handler } = setup(recipeRow())

    expect((await requestUpload(handler, body)).statusCode).toBe(400)
  })

  it('returns 500 when the store fails', async () => {
    const store: RecipeStore = { ...setup().store, startImageUpload: async () => Promise.reject(new Error('boom')) }

    expect((await createRecipeImageHandler(store)(uploadRequest({ recipeId: RECIPE_ID, imageType: 'cover' }))).statusCode).toBe(500)
  })
})

describe('Unknown route', () => {
  it('returns 404', async () => {
    const { handler } = setup()

    expect((await handler(makeEvent({ routeKey: 'GET /unknown' }))).statusCode).toBe(404)
  })
})
