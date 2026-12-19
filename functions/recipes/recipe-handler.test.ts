import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { createRecipeHandler } from './recipe-handler'
import { coverImageOf, stepImageOf } from './recipe-image'
import type { RecipePersistence, RecipeRow } from './recipe-persistence'
import { createInMemoryRecipePersistence } from './recipe-persistence-memory'
import { createRecipeStore } from './recipe-store'

// Build a fake JWT with the given payload (header.payload.signature)
function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = 'fake-signature'
  return `${header}.${body}.${signature}`
}

const contributorToken = fakeJwt({ 'cognito:groups': ['contributor'], sub: 'contributor-user-id', email: 'contributor@example.com', name: 'Test Contributor' })
const adminToken = fakeJwt({ 'cognito:groups': ['admin'], sub: 'admin-user-id', email: 'admin@example.com', name: 'Admin User' })

function makeEvent(overrides: Partial<APIGatewayProxyEventV2> = {}): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: 'GET /recipes',
    rawPath: '/recipes',
    rawQueryString: '',
    headers: {},
    requestContext: {
      accountId: '123456789012',
      apiId: 'test-api',
      domainName: 'test.execute-api.eu-west-2.amazonaws.com',
      domainPrefix: 'test',
      http: {
        method: 'GET',
        path: '/recipes',
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'test',
      },
      requestId: 'test-request-id',
      routeKey: 'GET /recipes',
      stage: '$default',
      time: '01/Jan/2026:00:00:00 +0000',
      timeEpoch: 0,
    },
    isBase64Encoded: false,
    ...overrides,
  } as APIGatewayProxyEventV2
}

// Sample published recipe item as it would appear in DynamoDB
function publishedRecipeItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'recipe-uuid-1',
    slug: 'slow-cooked-lamb-ragu',
    title: 'Slow-Cooked Lamb Ragu',
    intro: 'A rich, hearty ragu.',
    coverImage: { alt: 'A bowl of lamb ragu' },
    ingredients: [{ item: 'lamb shoulder', quantity: '1', unit: 'kg' }],
    steps: [{ stepId: 'a0000000-0000-4000-8000-000000000001', order: 1, text: 'Season the lamb and sear.' }],
    tags: new Set(['Italian', 'Slow Cook']),
    prepTime: 20,
    cookTime: 240,
    servings: 4,
    status: 'published',
    authorId: 'contributor-user-id',
    authorName: 'Test Contributor',
    createdAt: '2026-04-08T12:00:00Z',
    updatedAt: '2026-04-08T14:30:00Z',
    ...overrides,
  }
}

function draftRecipeItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return publishedRecipeItem({ status: 'draft', slug: 'my-draft-recipe', title: 'My Draft Recipe', ...overrides })
}

describe('Unknown route', () => {
  it('returns 404 for unmatched route', async () => {
    const routes = createRecipeHandler(createRecipeStore({ persistence: createInMemoryRecipePersistence(), clock: () => new Date() }))

    const result = await routes(makeEvent({ routeKey: 'GET /unknown', rawPath: '/unknown' }))

    expect(result.statusCode).toBe(404)
    expect(JSON.parse(result.body as string)).toHaveProperty('error')
  })
})

describe('PATCH /recipes/{id}', () => {
  const NOW = new Date('2026-12-19T12:00:00Z')
  const NOW_SECONDS = NOW.getTime() / 1000
  const FRESH_EXPIRY = NOW_SECONDS + 30 * 24 * 60 * 60
  const stepA = 'a0000000-0000-4000-8000-00000000000a'
  const stepB = 'a0000000-0000-4000-8000-00000000000b'
  const slug = 'slow-cooked-lamb-ragu'
  const coverKey = `recipes/${slug}/cover`
  const stepKey = (stepId: string) => `recipes/${slug}/step-${stepId}`

  const recipeWithImages = (overrides: Record<string, unknown> = {}) =>
    publishedRecipeItem({
      coverImage: { alt: 'A bowl of lamb ragu' },
      steps: [
        { stepId: stepA, order: 1, text: 'Sear.', image: { alt: 'seared lamb' } },
        { stepId: stepB, order: 2, text: 'Simmer.', image: { alt: 'simmering' } },
      ],
      imageStatus: { [coverKey]: 100, [stepKey(stepA)]: 200, [stepKey(stepB)]: 300 },
      ...overrides,
    })
  const plainRecipe = (overrides: Record<string, unknown> = {}) => publishedRecipeItem({ imageStatus: {}, ...overrides })
  const liveDraft = (overrides: Record<string, unknown> = {}) => draftRecipeItem({ ttl: NOW_SECONDS + 60, imageStatus: {}, ...overrides })

  function setupWith(persistence: RecipePersistence) {
    const routes = createRecipeHandler(createRecipeStore({ persistence, clock: () => NOW }))
    return async function patch(body: unknown, { token = adminToken, id = 'recipe-uuid-1' }: { token?: string | null; id?: string } = {}) {
      const result = await routes(
        makeEvent({
          routeKey: 'PATCH /recipes/{id}',
          headers: token ? { authorization: `Bearer ${token}` } : {},
          pathParameters: { id },
          body: JSON.stringify(body),
        }),
      )
      return { statusCode: result.statusCode, body: JSON.parse(result.body as string), raw: result.body as string }
    }
  }

  function setup(...rows: RecipeRow[]) {
    const persistence = createInMemoryRecipePersistence(rows)
    return { persistence, patch: setupWith(persistence) }
  }

  const stored = async (persistence: RecipePersistence) => persistence.getById('recipe-uuid-1')

  describe('auth', () => {
    it('returns 401 without a token', async () => {
      expect((await setup(plainRecipe()).patch({ title: 'Changed' }, { token: null })).statusCode).toBe(401)
    })

    it("returns 403 when a contributor edits another author's recipe, saving nothing", async () => {
      const { persistence, patch } = setup(plainRecipe({ authorId: 'other-contributor-id' }))

      expect((await patch({ title: 'Changed' }, { token: contributorToken })).statusCode).toBe(403)
      expect((await stored(persistence))?.title).toBe('Slow-Cooked Lamb Ragu')
    })

    it.each([
      ['the author', contributorToken],
      ['an admin', adminToken],
    ])('lets %s edit the recipe', async (_, token) => {
      const { persistence, patch } = setup(plainRecipe())

      expect((await patch({ title: 'Changed' }, { token })).statusCode).toBe(200)
      expect((await stored(persistence))?.title).toBe('Changed')
    })
  })

  it('returns 404 for a missing recipe and for an expired Draft', async () => {
    const { patch } = setup(draftRecipeItem({ ttl: NOW_SECONDS - 60 }))

    expect(await patch({ title: 'Changed' })).toEqual(expect.objectContaining({ statusCode: 404, body: { error: 'Recipe not found' } }))
    expect((await patch({ title: 'Changed' }, { id: 'missing' })).statusCode).toBe(404)
  })

  it("saves the editor's real payload, ignoring the status it sends", async () => {
    const { persistence, patch } = setup(liveDraft({ steps: [] }))
    const payload = {
      title: 'Lamb Ragu',
      intro: 'Rich.',
      prepTime: 20,
      cookTime: 240,
      servings: 4,
      tags: ['Italian'],
      ingredients: [{ item: 'lamb', quantity: '1', unit: 'kg' }],
      steps: [{ stepId: stepA, order: 1, text: 'Sear.' }],
      coverImage: { alt: 'A bowl of ragu' },
      status: 'published',
      slug: 'my-draft-recipe',
    }

    const { statusCode, body } = await patch(payload)

    expect(statusCode).toBe(200)
    const { status: _status, ...saved } = payload
    expect(body).toEqual(expect.objectContaining({ ...saved, status: 'draft', updatedAt: NOW.toISOString() }))
    expect(await stored(persistence)).toEqual(expect.objectContaining({ ...saved, status: 'draft' }))
  })

  it('returns the recipe with processedAt composed and without imageStatus', async () => {
    const { body, raw } = await setup(recipeWithImages()).patch({ title: 'Changed' })

    expect(body.coverImage).toEqual({ alt: 'A bowl of lamb ragu', processedAt: 100 })
    expect(body.steps[0].image).toEqual({ alt: 'seared lamb', processedAt: 200 })
    expect(raw).not.toContain('imageStatus')
  })

  it('leaves imageStatus and other fields that are not editable unchanged', async () => {
    const { persistence, patch } = setup(plainRecipe({ coverImage: { alt: 'cover' } }))

    const { statusCode } = await patch({ imageStatus: { [coverKey]: 1 }, authorId: 'someone-else', createdAt: '2000-01-01T00:00:00Z' })

    expect(statusCode).toBe(200)
    expect(await stored(persistence)).toEqual(
      expect.objectContaining({ coverImage: { alt: 'cover' }, authorId: 'contributor-user-id', createdAt: '2026-04-08T12:00:00Z' }),
    )
  })

  it('returns 400 invalid_field for a wrong-typed editable field, saving nothing', async () => {
    const { persistence, patch } = setup(plainRecipe())

    expect(await patch({ title: 'Changed', servings: 'four' })).toEqual(
      expect.objectContaining({ statusCode: 400, body: { error: 'invalid_field', field: 'servings' } }),
    )
    expect((await stored(persistence))?.title).toBe('Slow-Cooked Lamb Ragu')
  })

  it.each<[string, unknown, string]>([
    ['a step with no stepId', { steps: [{ text: 'Sear.' }] }, 'invalid_stepId'],
    ['a stepId that is not a UUID', { steps: [{ stepId: 'step-1' }] }, 'invalid_stepId'],
    ['two steps sharing a stepId', { steps: [{ stepId: stepA }, { stepId: stepA }] }, 'duplicate_stepId'],
    ['an invalid slug', { slug: 'Not A Slug' }, 'invalid_slug'],
  ])('returns 400 for %s', async (_, body, error) => {
    expect(await setup(plainRecipe()).patch(body)).toEqual(expect.objectContaining({ statusCode: 400, body: expect.objectContaining({ error }) }))
  })

  describe('Draft Expiry', () => {
    it("refreshes a Draft's expiry", async () => {
      const { persistence, patch } = setup(liveDraft())

      await patch({ title: 'Changed' })

      expect((await stored(persistence))?.ttl).toBe(FRESH_EXPIRY)
    })

    it('sets no expiry on a Published Recipe', async () => {
      const { persistence, patch } = setup(plainRecipe())

      await patch({ title: 'Changed' })

      expect(await stored(persistence)).not.toHaveProperty('ttl')
    })
  })

  describe('slug changes', () => {
    it('moves a recipe with no images to a free slug', async () => {
      const { persistence, patch } = setup(plainRecipe())

      expect(await patch({ slug: 'lamb-shoulder-ragu' })).toEqual(expect.objectContaining({ statusCode: 200, body: expect.objectContaining({ slug: 'lamb-shoulder-ragu' }) }))
      expect((await stored(persistence))?.slug).toBe('lamb-shoulder-ragu')
    })

    it('returns 409 slug_taken for a slug another recipe holds', async () => {
      const { patch } = setup(plainRecipe(), liveDraft({ id: 'recipe-uuid-2', slug: 'lamb-shoulder-ragu' }))

      expect(await patch({ slug: 'lamb-shoulder-ragu' })).toEqual(
        expect.objectContaining({ statusCode: 409, body: { error: 'slug_taken', message: 'Slug "lamb-shoulder-ragu" is already in use.' } }),
      )
    })

    const SLUG_LOCKED = {
      error: 'slug_locked',
      message: 'Cannot change slug after images have been uploaded. Delete uploaded images first.',
    }

    it('returns 409 slug_locked for a recipe with a processed image', async () => {
      const { persistence, patch } = setup(recipeWithImages())

      expect(await patch({ slug: 'lamb-shoulder-ragu' })).toEqual(expect.objectContaining({ statusCode: 409, body: SLUG_LOCKED }))
      expect((await stored(persistence))?.slug).toBe(slug)
    })

    it('returns 409 slug_locked when the precondition fails at commit', async () => {
      const persistence = createInMemoryRecipePersistence([recipeWithImages()])
      const stale = createInMemoryRecipePersistence([plainRecipe()])
      const patch = setupWith({ ...persistence, getById: stale.getById })

      expect(await patch({ slug: 'lamb-shoulder-ragu' })).toEqual(expect.objectContaining({ statusCode: 409, body: SLUG_LOCKED }))
      expect((await stored(persistence))?.slug).toBe(slug)
    })

    it('returns 409 conflict when the slug changed underneath', async () => {
      const persistence = createInMemoryRecipePersistence([plainRecipe({ slug: 'lamb-stew' })])
      const stale = createInMemoryRecipePersistence([plainRecipe()])
      const patch = setupWith({ ...persistence, getById: stale.getById })

      expect(await patch({ slug: 'lamb-shoulder-ragu' })).toEqual(
        expect.objectContaining({ statusCode: 409, body: { error: 'conflict', message: 'Recipe was modified by another request. Please retry.' } }),
      )
    })
  })

  describe('dropped images', () => {
    it('removing the cover deletes its variants and frees the Slug Lock', async () => {
      const { persistence, patch } = setup(recipeWithImages({ steps: [], imageStatus: { [coverKey]: 100 } }))

      expect((await patch({ coverImage: null })).statusCode).toBe(200)

      expect(persistence.deletedImages).toEqual([coverImageOf(slug)])
      expect((await patch({ slug: 'lamb-shoulder-ragu' })).statusCode).toBe(200)
    })

    it("removing a step deletes only that step's variants, keeping the others processed", async () => {
      const { persistence, patch } = setup(recipeWithImages())

      const { body } = await patch({ steps: [{ stepId: stepA, order: 1, text: 'Sear.', image: { alt: 'seared lamb' } }] })

      expect(body.steps).toEqual([{ stepId: stepA, order: 1, text: 'Sear.', image: { alt: 'seared lamb', processedAt: 200 } }])
      expect(persistence.deletedImages).toEqual([stepImageOf(slug, stepB)])
    })

    it('reordering steps deletes nothing', async () => {
      const { persistence, patch } = setup(recipeWithImages())

      await patch({ steps: [{ stepId: stepB, order: 1 }, { stepId: stepA, order: 2 }] })

      expect(persistence.deletedImages).toEqual([])
    })

    it('ignores a client-supplied processedAt', async () => {
      const { persistence, patch } = setup(plainRecipe())

      await patch({ coverImage: { alt: 'cover', processedAt: 1 } })

      expect((await stored(persistence))?.coverImage).toEqual({ alt: 'cover' })
    })
  })
})

describe('Recipe read routes', () => {
  const NOW = new Date('2026-12-19T12:00:00Z')
  const NOW_SECONDS = NOW.getTime() / 1000
  const stepId1 = 'a0000000-0000-4000-8000-000000000001'
  const stepId2 = 'a0000000-0000-4000-8000-000000000002'

  const liveDraft = (overrides: Record<string, unknown> = {}) => draftRecipeItem({ ttl: NOW_SECONDS + 60, ...overrides })
  const expiredDraft = (overrides: Record<string, unknown> = {}) => draftRecipeItem({ ttl: NOW_SECONDS - 60, ...overrides })

  function handlerWith(...rows: RecipeRow[]) {
    return createRecipeHandler(createRecipeStore({ persistence: createInMemoryRecipePersistence(rows), clock: () => NOW }))
  }

  async function get(
    routeHandler: ReturnType<typeof handlerWith>,
    routeKey: string,
    { token, pathParameters }: { token?: string; pathParameters?: Record<string, string> } = {},
  ) {
    const result = await routeHandler(
      makeEvent({ routeKey, headers: token ? { authorization: `Bearer ${token}` } : {}, pathParameters }),
    )
    return { statusCode: result.statusCode, body: JSON.parse(result.body as string) }
  }

  describe('GET /recipes', () => {
    it('returns the lightweight fields of Published Recipes only, with tags as an array', async () => {
      const routes = handlerWith(publishedRecipeItem(), liveDraft({ id: 'draft-1' }))

      const { statusCode, body } = await get(routes, 'GET /recipes')

      expect(statusCode).toBe(200)
      expect(body).toEqual([
        {
          id: 'recipe-uuid-1',
          title: 'Slow-Cooked Lamb Ragu',
          slug: 'slow-cooked-lamb-ragu',
          coverImage: { alt: 'A bowl of lamb ragu' },
          tags: ['Italian', 'Slow Cook'],
          prepTime: 20,
          cookTime: 240,
          servings: 4,
          createdAt: '2026-04-08T12:00:00Z',
        },
      ])
    })
  })

  describe('GET /recipes/{slug}', () => {
    it('returns the full Published Recipe, with processedAt composed and imageStatus left out', async () => {
      const routes = handlerWith(
        publishedRecipeItem({
          steps: [
            { stepId: stepId1, order: 1, text: 'Sear.', image: { alt: 'seared' } },
            { stepId: stepId2, order: 2, text: 'Simmer.', image: { alt: 'simmering' } },
          ],
          imageStatus: {
            'recipes/slow-cooked-lamb-ragu/cover': 0,
            [`recipes/slow-cooked-lamb-ragu/step-${stepId1}`]: 1_745_000_000_002,
            'recipes/recipe-uuid-1/cover': 9,
          },
        }),
      )

      const { statusCode, body } = await get(routes, 'GET /recipes/{slug}', { pathParameters: { slug: 'slow-cooked-lamb-ragu' } })

      expect(statusCode).toBe(200)
      expect(body).toEqual({
        id: 'recipe-uuid-1',
        slug: 'slow-cooked-lamb-ragu',
        title: 'Slow-Cooked Lamb Ragu',
        intro: 'A rich, hearty ragu.',
        coverImage: { alt: 'A bowl of lamb ragu', processedAt: 0 },
        ingredients: [{ item: 'lamb shoulder', quantity: '1', unit: 'kg' }],
        steps: [
          { stepId: stepId1, order: 1, text: 'Sear.', image: { alt: 'seared', processedAt: 1_745_000_000_002 } },
          { stepId: stepId2, order: 2, text: 'Simmer.', image: { alt: 'simmering' } },
        ],
        tags: ['Italian', 'Slow Cook'],
        prepTime: 20,
        cookTime: 240,
        servings: 4,
        status: 'published',
        authorId: 'contributor-user-id',
        authorName: 'Test Contributor',
        createdAt: '2026-04-08T12:00:00Z',
        updatedAt: '2026-04-08T14:30:00Z',
      })
    })

    it('returns 404 for a slug only a Draft holds, without leaking it', async () => {
      const routes = handlerWith(liveDraft())

      const { statusCode, body } = await get(routes, 'GET /recipes/{slug}', { pathParameters: { slug: 'my-draft-recipe' } })

      expect(statusCode).toBe(404)
      expect(body).toEqual({ error: 'Recipe not found' })
    })

    it('returns 404 for an unknown slug', async () => {
      const { statusCode } = await get(handlerWith(), 'GET /recipes/{slug}', { pathParameters: { slug: 'nothing-here' } })

      expect(statusCode).toBe(404)
    })
  })

  describe('GET /me/recipes', () => {
    it("returns the caller's live recipes, full and newest first", async () => {
      const routes = handlerWith(
        publishedRecipeItem({ id: 'older', createdAt: '2026-01-01T00:00:00Z' }),
        liveDraft({ id: 'newer', createdAt: '2026-02-01T00:00:00Z' }),
        expiredDraft({ id: 'expired', createdAt: '2026-03-01T00:00:00Z' }),
        publishedRecipeItem({ id: 'someone-else', authorId: 'other-user-id' }),
      )

      const { statusCode, body } = await get(routes, 'GET /me/recipes', { token: contributorToken })

      expect(statusCode).toBe(200)
      expect(body.map((recipe: { id: string }) => recipe.id)).toEqual(['newer', 'older'])
      expect(body[1]).toEqual(expect.objectContaining({ intro: 'A rich, hearty ragu.', tags: ['Italian', 'Slow Cook'] }))
      expect(body[1]).not.toHaveProperty('imageStatus')
    })

    it('returns 401 without a token', async () => {
      expect((await get(handlerWith(), 'GET /me/recipes')).statusCode).toBe(401)
    })
  })

  describe('GET /recipes/admin', () => {
    it('returns 401 without a token and 403 for a non-admin', async () => {
      expect((await get(handlerWith(), 'GET /recipes/admin')).statusCode).toBe(401)
      expect((await get(handlerWith(), 'GET /recipes/admin', { token: contributorToken })).statusCode).toBe(403)
    })

    it('lists Published Recipes then live Drafts in the admin projection, leaving out expired Drafts', async () => {
      const routes = handlerWith(publishedRecipeItem(), liveDraft({ id: 'draft-1' }), expiredDraft({ id: 'expired' }))

      const { statusCode, body } = await get(routes, 'GET /recipes/admin', { token: adminToken })

      expect(statusCode).toBe(200)
      expect(body.map((recipe: { id: string }) => recipe.id)).toEqual(['recipe-uuid-1', 'draft-1'])
      expect(body[0]).toEqual({
        id: 'recipe-uuid-1',
        title: 'Slow-Cooked Lamb Ragu',
        slug: 'slow-cooked-lamb-ragu',
        coverImage: { alt: 'A bowl of lamb ragu' },
        tags: ['Italian', 'Slow Cook'],
        prepTime: 20,
        cookTime: 240,
        servings: 4,
        createdAt: '2026-04-08T12:00:00Z',
        status: 'published',
        updatedAt: '2026-04-08T14:30:00Z',
      })
    })
  })

  describe('GET /recipes/admin/{id}', () => {
    const byId = (id: string, token?: string) => ({ token, pathParameters: { id } })

    it('returns 401 without a token and 403 for a non-admin', async () => {
      const routes = handlerWith(publishedRecipeItem())

      expect((await get(routes, 'GET /recipes/admin/{id}', byId('recipe-uuid-1'))).statusCode).toBe(401)
      expect((await get(routes, 'GET /recipes/admin/{id}', byId('recipe-uuid-1', contributorToken))).statusCode).toBe(403)
    })

    it('returns a live Draft in full to an admin', async () => {
      const routes = handlerWith(liveDraft({ id: 'draft-1', imageStatus: {} }))

      const { statusCode, body } = await get(routes, 'GET /recipes/admin/{id}', byId('draft-1', adminToken))

      expect(statusCode).toBe(200)
      expect(body).toEqual(expect.objectContaining({ id: 'draft-1', status: 'draft', ttl: NOW_SECONDS + 60, tags: ['Italian', 'Slow Cook'] }))
      expect(body).not.toHaveProperty('imageStatus')
    })

    it('returns 404 for a missing recipe and for an expired Draft', async () => {
      const routes = handlerWith(expiredDraft({ id: 'expired' }))

      expect((await get(routes, 'GET /recipes/admin/{id}', byId('missing', adminToken))).statusCode).toBe(404)
      expect((await get(routes, 'GET /recipes/admin/{id}', byId('expired', adminToken))).statusCode).toBe(404)
    })
  })

  describe('GET /recipes/tags', () => {
    it('counts the tags of Published Recipes, sorted by tag, ignoring Drafts', async () => {
      const routes = handlerWith(
        publishedRecipeItem({ id: '1', tags: new Set(['Italian', 'Slow Cook']) }),
        publishedRecipeItem({ id: '2', tags: ['Italian'] }),
        liveDraft({ id: '3', tags: ['Vegan'] }),
      )

      const { statusCode, body } = await get(routes, 'GET /recipes/tags')

      expect(statusCode).toBe(200)
      expect(body).toEqual([
        { tag: 'Italian', count: 2 },
        { tag: 'Slow Cook', count: 1 },
      ])
    })

    it('returns an empty list when nothing is published', async () => {
      expect((await get(handlerWith(liveDraft()), 'GET /recipes/tags')).body).toEqual([])
    })
  })
})

describe('Recipe lifecycle routes', () => {
  const NOW = new Date('2026-12-19T12:00:00Z')
  const NOW_SECONDS = NOW.getTime() / 1000
  const FRESH_EXPIRY = NOW_SECONDS + 30 * 24 * 60 * 60
  const stepId = 'a0000000-0000-4000-8000-000000000001'
  const coverKey = 'recipes/my-draft-recipe/cover'
  const stepKey = `recipes/my-draft-recipe/step-${stepId}`

  const readyDraft = (overrides: Record<string, unknown> = {}) =>
    draftRecipeItem({
      ttl: NOW_SECONDS + 60,
      steps: [{ stepId, order: 1, text: 'Sear.', image: { alt: 'seared' } }],
      imageStatus: { [coverKey]: 100, [stepKey]: 200 },
      ...overrides,
    })
  const expiredDraft = () => draftRecipeItem({ ttl: NOW_SECONDS - 60 })

  function setup(...rows: RecipeRow[]) {
    const persistence = createInMemoryRecipePersistence(rows)
    const routes = createRecipeHandler(createRecipeStore({ persistence, clock: () => NOW }))
    async function call(routeKey: string, { token, id, body }: { token?: string; id?: string; body?: unknown } = {}) {
      const result = await routes(
        makeEvent({
          routeKey,
          headers: token ? { authorization: `Bearer ${token}` } : {},
          pathParameters: id ? { id } : undefined,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      return { statusCode: result.statusCode, body: JSON.parse(result.body as string) }
    }
    return { persistence, call }
  }

  describe.each([
    ['POST /recipes/drafts', undefined],
    ['PATCH /recipes/{id}/publish', 'recipe-uuid-1'],
    ['PATCH /recipes/{id}/unpublish', 'recipe-uuid-1'],
  ])('%s auth', (routeKey, id) => {
    it('returns 401 without a token', async () => {
      expect((await setup(readyDraft()).call(routeKey, { id })).statusCode).toBe(401)
    })

    it('returns 403 for a contributor, even the author', async () => {
      expect((await setup(readyDraft()).call(routeKey, { id, token: contributorToken })).statusCode).toBe(403)
    })
  })

  describe('POST /recipes/drafts', () => {
    it('creates a Draft with the requested slug, expiring in 30 days, credited to the caller', async () => {
      const { persistence, call } = setup()

      const { statusCode, body } = await call('POST /recipes/drafts', { token: adminToken, body: { slug: 'beans-on-toast' } })

      expect(statusCode).toBe(201)
      expect(body).toEqual({ id: expect.any(String), slug: 'beans-on-toast' })
      expect(await persistence.getById(body.id)).toEqual(
        expect.objectContaining({ status: 'draft', ttl: FRESH_EXPIRY, authorId: 'admin-user-id', authorName: 'Admin User', title: '' }),
      )
    })

    it('generates a draft-<id> slug when none is given', async () => {
      const { body } = await setup().call('POST /recipes/drafts', { token: adminToken, body: {} })

      expect(body.slug).toBe(`draft-${body.id.slice(0, 8)}`)
    })

    it.each(['BEANS', '  beans  ', 'admin', 'drafts'])('returns 400 invalid_slug for %j', async (slug) => {
      const { statusCode, body } = await setup().call('POST /recipes/drafts', { token: adminToken, body: { slug } })

      expect(statusCode).toBe(400)
      expect(body).toEqual({ error: 'invalid_slug' })
    })

    it('returns 409 slug_taken when a live recipe holds the slug', async () => {
      const { statusCode, body } = await setup(publishedRecipeItem({ slug: 'beans-on-toast' })).call('POST /recipes/drafts', {
        token: adminToken,
        body: { slug: 'beans-on-toast' },
      })

      expect(statusCode).toBe(409)
      expect(body).toEqual({ error: 'slug_taken', message: 'Slug "beans-on-toast" is already in use.' })
    })

    it('takes a slug held only by an expired Draft', async () => {
      const { statusCode } = await setup(expiredDraft()).call('POST /recipes/drafts', { token: adminToken, body: { slug: 'my-draft-recipe' } })

      expect(statusCode).toBe(201)
    })
  })

  describe('PATCH /recipes/{id}/publish', () => {
    it('publishes a ready Draft, returning it with processedAt composed and without imageStatus or an expiry', async () => {
      const { statusCode, body } = await setup(readyDraft()).call('PATCH /recipes/{id}/publish', { token: adminToken, id: 'recipe-uuid-1' })

      expect(statusCode).toBe(200)
      expect(body).toEqual(
        expect.objectContaining({
          status: 'published',
          coverImage: { alt: 'A bowl of lamb ragu', processedAt: 100 },
          steps: [{ stepId, order: 1, text: 'Sear.', image: { alt: 'seared', processedAt: 200 } }],
        }),
      )
      expect(body).not.toHaveProperty('imageStatus')
      expect(body).not.toHaveProperty('ttl')
    })

    it('returns 400 with field errors while an image is still processing', async () => {
      const { statusCode, body } = await setup(readyDraft({ imageStatus: { [stepKey]: 200 } })).call('PATCH /recipes/{id}/publish', {
        token: adminToken,
        id: 'recipe-uuid-1',
      })

      expect(statusCode).toBe(400)
      expect(body).toEqual({ errors: { coverImage: { processedAt: 'Cover image still processing' } } })
    })

    it('returns 200 for a recipe that is already published', async () => {
      const { statusCode, body } = await setup(readyDraft({ status: 'published', ttl: undefined })).call('PATCH /recipes/{id}/publish', {
        token: adminToken,
        id: 'recipe-uuid-1',
      })

      expect(statusCode).toBe(200)
      expect(body.status).toBe('published')
    })
  })

  describe('PATCH /recipes/{id}/unpublish', () => {
    it('turns a Published Recipe back into a Draft expiring in 30 days, without imageStatus', async () => {
      const { statusCode, body } = await setup(readyDraft({ status: 'published', ttl: undefined })).call('PATCH /recipes/{id}/unpublish', {
        token: adminToken,
        id: 'recipe-uuid-1',
      })

      expect(statusCode).toBe(200)
      expect(body).toEqual(expect.objectContaining({ status: 'draft', ttl: FRESH_EXPIRY, coverImage: { alt: 'A bowl of lamb ragu', processedAt: 100 } }))
      expect(body).not.toHaveProperty('imageStatus')
    })

    it('returns 200 for a recipe that is already a Draft', async () => {
      const { statusCode, body } = await setup(readyDraft()).call('PATCH /recipes/{id}/unpublish', { token: adminToken, id: 'recipe-uuid-1' })

      expect(statusCode).toBe(200)
      expect(body.ttl).toBe(NOW_SECONDS + 60)
    })
  })

  describe('DELETE /recipes/{id}', () => {
    it('returns 401 without a token', async () => {
      expect((await setup(readyDraft()).call('DELETE /recipes/{id}', { id: 'recipe-uuid-1' })).statusCode).toBe(401)
    })

    it.each([
      ['the author', contributorToken],
      ['an admin', adminToken],
    ])("lets %s delete the recipe and its slug's images", async (_, token) => {
      const { persistence, call } = setup(readyDraft())

      const { statusCode, body } = await call('DELETE /recipes/{id}', { token, id: 'recipe-uuid-1' })

      expect(statusCode).toBe(200)
      expect(body).toEqual({ message: 'Recipe deleted successfully' })
      expect(await persistence.getById('recipe-uuid-1')).toBeUndefined()
      expect(persistence.slugsWithImagesRemoved).toEqual(['my-draft-recipe'])
    })

    it("returns 403 when a contributor deletes another author's recipe, deleting nothing", async () => {
      const { persistence, call } = setup(readyDraft({ authorId: 'other-contributor-id' }))

      expect((await call('DELETE /recipes/{id}', { token: contributorToken, id: 'recipe-uuid-1' })).statusCode).toBe(403)
      expect(await persistence.getById('recipe-uuid-1')).toBeDefined()
    })
  })

  describe.each(['PATCH /recipes/{id}/publish', 'PATCH /recipes/{id}/unpublish', 'DELETE /recipes/{id}'])('%s on a gone recipe', (routeKey) => {
    it.each([
      ['an expired Draft', expiredDraft()],
      ['a missing recipe', draftRecipeItem({ id: 'another-id' })],
    ])('returns 404 for %s', async (_, seeded) => {
      const { statusCode, body } = await setup(seeded).call(routeKey, { token: adminToken, id: 'recipe-uuid-1' })

      expect(statusCode).toBe(404)
      expect(body).toEqual({ error: 'Recipe not found' })
    })
  })
})
