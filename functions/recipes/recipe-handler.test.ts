import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { S3Client, DeleteObjectsCommand } from '@aws-sdk/client-s3'
import { DynamoDBDocumentClient, QueryCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { marshall } from '@aws-sdk/util-dynamodb'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { mockClient } from 'aws-sdk-client-mock'

const ddbMock = mockClient(DynamoDBDocumentClient)
const s3Mock = mockClient(S3Client)

// Set environment variables before importing handler
process.env.TABLE_NAME = 'test-recipes-table'
process.env.IMAGE_BUCKET_NAME = 'test-recipe-images-bucket'

// Import handler after mock setup
import { createRecipeHandler, handler } from './recipe-handler'
import type { RecipeRow } from './recipe-persistence'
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

describe('Recipe Lambda handler', () => {
  beforeEach(() => {
    ddbMock.reset()
    s3Mock.reset()
  })

  // ─── PATCH /recipes/{id} — update recipe ────────────────────────────
  describe('PATCH /recipes/{id} — update recipe', () => {
    it('returns 200 when contributor updates their own recipe', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({ authorId: 'contributor-user-id' }),
      })
      ddbMock.on(UpdateCommand).resolves({
        Attributes: publishedRecipeItem({ authorId: 'contributor-user-id', title: 'Updated Title' }),
      })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ title: 'Updated Title', intro: 'Updated intro.' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
    })

    it('returns 403 when contributor tries to update another user\'s recipe', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({ authorId: 'other-contributor-id' }),
      })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ title: 'Hijacked Title' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(403)
      const body = JSON.parse(result.body as string)
      expect(body).toHaveProperty('error')
    })

    it('returns 200 when admin updates any recipe', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({ authorId: 'contributor-user-id' }),
      })
      ddbMock.on(UpdateCommand).resolves({
        Attributes: publishedRecipeItem({ authorId: 'contributor-user-id', title: 'Admin Updated' }),
      })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'Admin Updated' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
    })

    it('does not change slug when title is updated (slug is immutable)', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({ slug: 'slow-cooked-lamb-ragu', authorId: 'contributor-user-id' }),
      })
      ddbMock.on(UpdateCommand).resolves({
        Attributes: publishedRecipeItem({ slug: 'slow-cooked-lamb-ragu', title: 'Completely New Title', authorId: 'contributor-user-id' }),
      })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ title: 'Completely New Title' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      const body = JSON.parse(result.body as string)
      expect(body.slug).toBe('slow-cooked-lamb-ragu')
    })

    it('returns 401 without a valid token', async () => {
      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: {},
        body: JSON.stringify({ title: 'No Auth Update' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(401)
      const body = JSON.parse(result.body as string)
      expect(body).toHaveProperty('error')
    })
  })

  // ─── PATCH /recipes/{id} — draft-aware update and image-swap cleanup ─
  describe('PATCH /recipes/{id} — draft-aware update and image-swap cleanup', () => {
    it('refreshes ttl on a draft PATCH', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-04-19T12:00:00Z'))
      try {
        const oldItem = draftRecipeItem({ id: 'recipe-uuid-1', authorId: 'contributor-user-id' })
        ddbMock.on(GetCommand).resolves({ Item: oldItem })
        ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

        const event = makeEvent({
          routeKey: 'PATCH /recipes/{id}',
          rawPath: '/recipes/recipe-uuid-1',
          pathParameters: { id: 'recipe-uuid-1' },
          headers: { authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ title: 'Updated Draft Title' }),
        })

        const result = await handler(event)

        expect(result.statusCode).toBe(200)

        const updateCalls = ddbMock.commandCalls(UpdateCommand)
        expect(updateCalls).toHaveLength(1)
        const input = updateCalls[0].args[0].input
        const expectedTtl = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60
        expect(input.ExpressionAttributeValues).toBeDefined()
        expect((input.ExpressionAttributeValues as Record<string, unknown>)[':ttl']).toBe(expectedTtl)
      } finally {
        jest.useRealTimers()
      }
    })

    it('does NOT set ttl on a published PATCH', async () => {
      const oldItem = publishedRecipeItem({ id: 'recipe-uuid-1', authorId: 'contributor-user-id' })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'Updated Published Title' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      expect((input.ExpressionAttributeValues as Record<string, unknown>)[':ttl']).toBeUndefined()
      expect(input.UpdateExpression).toBeDefined()
      expect(input.UpdateExpression).not.toMatch(/\bttl\b/)
    })

    it('uses ReturnValues: ALL_OLD on the UpdateCommand', async () => {
      const oldItem = publishedRecipeItem({ id: 'recipe-uuid-1', authorId: 'contributor-user-id' })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'Any Update' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      expect(updateCalls[0].args[0].input.ReturnValues).toBe('ALL_OLD')
    })

    it('diffs image-removal against the UpdateCommand ALL_OLD snapshot, not the pre-read', async () => {
      // The pre-read has stepId-X but the atomic-old (the ALL_OLD snapshot) has stepId-Y.
      // The PATCH body drops both, but the cleanup must target the keys present in the
      // atomic-old snapshot — that's the source of truth for what was actually removed.
      const stepIdX = 'a0000000-0000-4000-8000-00000000000a'
      const stepIdY = 'a0000000-0000-4000-8000-00000000000b'
      const slug = 'lamb-ragu'

      const preReadItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        steps: [
          { stepId: stepIdX, order: 1, text: 'Pre-read step', image: { alt: 'pre-read alt' } },
        ],
      })
      const atomicOldItem = {
        ...preReadItem,
        steps: [
          { stepId: stepIdY, order: 1, text: 'Atomic-old step', image: { alt: 'atomic-old alt' } },
        ],
      }
      ddbMock.on(GetCommand).resolves({ Item: preReadItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: atomicOldItem })
      s3Mock.on(DeleteObjectsCommand).resolves({})

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ steps: [] }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const deleteCalls = s3Mock.commandCalls(DeleteObjectsCommand)
      expect(deleteCalls).toHaveLength(1)
      const keys = (deleteCalls[0].args[0].input.Delete?.Objects ?? []).map((o) => o.Key)
      // Diff must be against the atomic-old snapshot (stepIdY), not the pre-read (stepIdX).
      expect(keys).toContain(`recipes/${slug}/step-${stepIdY}-thumb.webp`)
      expect(keys).toContain(`recipes/${slug}/step-${stepIdY}-medium.webp`)
      expect(keys).toContain(`recipes/${slug}/step-${stepIdY}-full.webp`)
      expect(keys).not.toContain(`recipes/${slug}/step-${stepIdX}-thumb.webp`)
      expect(keys).not.toContain(`recipes/${slug}/step-${stepIdX}-medium.webp`)
      expect(keys).not.toContain(`recipes/${slug}/step-${stepIdX}-full.webp`)
      expect(keys).toHaveLength(3)
    })

    it('PATCH that does not drop any cover or step image triggers no S3 delete', async () => {
      const stepIdA = 'a0000000-0000-4000-8000-000000000001'
      const slug = 'lamb-ragu'
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        coverImage: { alt: 'Old alt' },
        steps: [
          { stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a' } },
        ],
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        // Updating only the cover alt and step text — no images dropped.
        body: JSON.stringify({
          coverImage: { alt: 'New alt' },
          steps: [
            { stepId: stepIdA, order: 1, text: 'A updated', image: { alt: 'a updated' } },
          ],
        }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0)
    })

    it('invokes UpdateCommand before DeleteObjectsCommand', async () => {
      const slug = 'lamb-ragu'
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        coverImage: { alt: 'Old alt' },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })

      const callOrder: string[] = []
      ddbMock.on(UpdateCommand).callsFake(async () => {
        callOrder.push('update')
        return { Attributes: oldItem }
      })
      s3Mock.on(DeleteObjectsCommand).callsFake(async () => {
        callOrder.push('delete')
        return {}
      })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        // Cover removal triggers the S3 delete under the new model.
        body: JSON.stringify({ coverImage: null }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(1)
      expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(1)
      expect(callOrder).toEqual(['update', 'delete'])
    })

    it('logs and swallows partial S3 delete failures without rolling back DDB', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const slug = 'lamb-ragu'
        const oldItem = publishedRecipeItem({
          id: 'recipe-uuid-1',
          slug,
          authorId: 'contributor-user-id',
          coverImage: { alt: 'Old alt' },
        })
        ddbMock.on(GetCommand).resolves({ Item: oldItem })
        ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })
        s3Mock.on(DeleteObjectsCommand).resolves({
          Errors: [{ Key: `recipes/${slug}/cover-thumb.webp`, Code: 'AccessDenied', Message: 'nope' }],
        })

        const event = makeEvent({
          routeKey: 'PATCH /recipes/{id}',
          rawPath: '/recipes/recipe-uuid-1',
          pathParameters: { id: 'recipe-uuid-1' },
          headers: { authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ coverImage: null }),
        })

        const result = await handler(event)

        expect(result.statusCode).toBe(200)
        const body = JSON.parse(result.body as string)
        expect(body.id).toBe('recipe-uuid-1')

        // Must have logged the partial failure somewhere observable.
        const logged = errorSpy.mock.calls.length + warnSpy.mock.calls.length
        expect(logged).toBeGreaterThan(0)
      } finally {
        errorSpy.mockRestore()
        warnSpy.mockRestore()
      }
    })

    it('silently drops status from the update body', async () => {
      const oldItem = publishedRecipeItem({ id: 'recipe-uuid-1', authorId: 'contributor-user-id' })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'x', status: 'published' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      expect((input.ExpressionAttributeNames as Record<string, string>)['#status']).toBeUndefined()
      expect((input.ExpressionAttributeValues as Record<string, unknown>)[':status']).toBeUndefined()
    })

    it('silently drops ttl from the update body', async () => {
      const oldItem = publishedRecipeItem({ id: 'recipe-uuid-1', authorId: 'contributor-user-id' })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'x', ttl: 12345 }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      // The user-supplied ttl value must not be present
      expect((input.ExpressionAttributeNames as Record<string, string>)['#ttl']).toBeUndefined()
      expect((input.ExpressionAttributeValues as Record<string, unknown>)[':ttl']).toBe(undefined)
    })
  })

  // ─── PATCH /recipes/{id} — slug acceptance and lock ─────────────────
  describe('PATCH /recipes/{id} — slug acceptance and lock', () => {
    it('returns 200 and updates the slug when imageStatus is empty and the new slug is unique', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(QueryCommand).resolves({ Items: [] })
      // Mock returns the OLD item — so the new slug only ends up in the response if the
      // handler actually puts it into `updates` (rather than stripping it).
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      const body = JSON.parse(result.body as string)
      expect(body.slug).toBe('new-slug')

      // The UpdateCommand should be invoked exactly once and must actually carry the new slug.
      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const values = updateCalls[0].args[0].input.ExpressionAttributeValues as Record<string, unknown>
      expect(values[':slug']).toBe('new-slug')
    })

    it('returns 409 slug_locked when imageStatus has at least one entry', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: { 'recipes/old-slug/cover': 1_745_000_000_000 },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(409)
      const body = JSON.parse(result.body as string)
      expect(body).toEqual({
        error: 'slug_locked',
        message: 'Cannot change slug after images have been uploaded. Delete uploaded images first.',
      })

      // In-memory check fails first — no UpdateCommand should be issued.
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it('returns 400 when the supplied slug is invalid', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'INVALID' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(400)
      // Validation must happen before any write.
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it('returns 409 slug_taken when the new slug is already in use by another recipe', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      // Slug-index returns a different recipe owning the desired slug.
      ddbMock.on(QueryCommand).resolves({ Items: [{ id: 'some-other-recipe-id' }] })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'taken-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(409)
      const body = JSON.parse(result.body as string)
      expect(body).toEqual({
        error: 'slug_taken',
        message: 'Slug "taken-slug" is already in use.',
      })
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it('returns 200 when the slug-index returns the recipe being patched (excludeId ignores self)', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      // Slug-index returns ONLY the recipe being patched — must not be treated as a collision.
      ddbMock.on(QueryCommand).resolves({ Items: [{ id: 'recipe-uuid-1' }] })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)
      // The handler must have queried the slug-index (proving slugExists ran with excludeId).
      const queryCalls = ddbMock.commandCalls(QueryCommand)
      expect(queryCalls.length).toBeGreaterThanOrEqual(1)
      const slugQuery = queryCalls.find((c) => c.args[0].input.IndexName === 'slug-index')
      expect(slugQuery).toBeDefined()

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const values = updateCalls[0].args[0].input.ExpressionAttributeValues as Record<string, unknown>
      expect(values[':slug']).toBe('new-slug')
    })

    it('UpdateCommand for a slug-changing PATCH includes a TOCTOU ConditionExpression with all three clauses', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(QueryCommand).resolves({ Items: [] })
      ddbMock.on(UpdateCommand).resolves({
        Attributes: { ...oldItem, slug: 'new-slug' },
      })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      const condition = input.ConditionExpression
      expect(typeof condition).toBe('string')
      // attribute_exists(id) clause
      expect(condition).toMatch(/attribute_exists\s*\(\s*id\s*\)/)
      // imageStatus-empty clause: attribute_not_exists OR size = :zero
      expect(condition).toMatch(/attribute_not_exists\s*\(\s*imageStatus\s*\)\s+OR\s+size\s*\(\s*imageStatus\s*\)\s*=\s*:zero/)
      // expected old slug clause (PRD specifies :expectedOldSlug, but accept :oldSlug for flexibility).
      expect(condition).toMatch(/slug\s*=\s*:(?:expectedOldSlug|oldSlug)/)

      const values = input.ExpressionAttributeValues as Record<string, unknown>
      expect(values[':zero']).toBe(0)
      // The expected-old-slug binding must be present and match the existing slug.
      const expectedOldSlugValue = values[':expectedOldSlug'] ?? values[':oldSlug']
      expect(expectedOldSlugValue).toBe('old-slug')
    })

    it('maps ConditionalCheckFailedException to 409 slug_locked when the atomic snapshot shows imageStatus has been populated', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      // The race-loss snapshot rides on err.Item as raw, marshalled AttributeValues —
      // lib-dynamodb does not unmarshall a thrown exception's Item, so the handler must.
      const atomicSnapshot = {
        ...oldItem,
        imageStatus: { 'recipes/old-slug/cover': 1_745_000_000_000 },
      }
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(QueryCommand).resolves({ Items: [] })
      ddbMock.on(UpdateCommand).rejects(
        new ConditionalCheckFailedException({
          $metadata: {},
          message: 'The conditional request failed',
          Item: marshall(atomicSnapshot),
        }),
      )

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(409)
      const body = JSON.parse(result.body as string)
      expect(body.error).toBe('slug_locked')
      // Race-loss path must not issue a second Get — only the pre-read.
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(1)
    })

    it('maps ConditionalCheckFailedException to 409 conflict when the atomic snapshot shows the slug changed underneath', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      const atomicSnapshot = {
        ...oldItem,
        slug: 'someone-else-changed-it',
        imageStatus: {},
      }
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(QueryCommand).resolves({ Items: [] })
      ddbMock.on(UpdateCommand).rejects(
        new ConditionalCheckFailedException({
          $metadata: {},
          message: 'The conditional request failed',
          Item: marshall(atomicSnapshot),
        }),
      )

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(409)
      const body = JSON.parse(result.body as string)
      expect(body.error).toBe('conflict')
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(1)
    })

    it('falls back to 409 conflict when the conditional failure carries no Item snapshot', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: {},
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(QueryCommand).resolves({ Items: [] })
      ddbMock.on(UpdateCommand).rejects(
        new ConditionalCheckFailedException({
          $metadata: {},
          message: 'The conditional request failed',
        }),
      )

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ slug: 'new-slug' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(409)
      const body = JSON.parse(result.body as string)
      expect(body.error).toBe('conflict')
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(1)
    })

    it('does NOT add a ConditionExpression when slug is omitted from the patch body', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: 'old-slug',
        authorId: 'contributor-user-id',
        imageStatus: { 'recipes/old-slug/cover': 1_745_000_000_000 },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${contributorToken}` },
        body: JSON.stringify({ title: 'Just a title change' }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      expect(updateCalls[0].args[0].input.ConditionExpression).toBeUndefined()
    })
  })

  // ─── Unknown route ──────────────────────────────────────────────────
  describe('Unknown route', () => {
    it('returns 404 for unmatched route', async () => {
      const event = makeEvent({
        routeKey: 'GET /unknown',
        rawPath: '/unknown',
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(404)
      const body = JSON.parse(result.body as string)
      expect(body).toHaveProperty('error')
    })
  })

  // ─── Response composition — processedAt + imageStatus stripping ─────
  describe('Response composition — processedAt + imageStatus stripping', () => {
    // A published recipe whose cover image and one step image both have matching
    // imageStatus entries, plus one step image without a matching entry.
    // Keys are derived from (slug, imageType[, stepId]).
    const composeSlug = 'slow-cooked-lamb-ragu'
    const stepId1 = 'a0000000-0000-4000-8000-000000000001'
    const stepId2 = 'a0000000-0000-4000-8000-000000000002'
    const coverKey = `recipes/${composeSlug}/cover`
    const step1Key = `recipes/${composeSlug}/step-${stepId1}`
    const coverTs = 1_745_000_000_001
    const step1Ts = 1_745_000_000_002

    function recipeWithImageStatus(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug: composeSlug,
        coverImage: { alt: 'A bowl of lamb ragu' },
        steps: [
          { stepId: stepId1, order: 1, text: 'Sear.', image: { alt: 'seared lamb' } },
          { stepId: stepId2, order: 2, text: 'Simmer.', image: { alt: 'simmering' } },
        ],
        imageStatus: { [coverKey]: coverTs, [step1Key]: step1Ts },
        ...overrides,
      })
    }

    // AC 5: PATCH /recipes/{id} response composes processedAt.
    it('PATCH /recipes/{id} response composes processedAt onto the returned recipe', async () => {
      const oldItem = recipeWithImageStatus({ authorId: 'contributor-user-id' })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const result = await handler(makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'Updated Title' }),
      }))

      expect(result.statusCode).toBe(200)
      const body = JSON.parse(result.body as string)
      expect(body.coverImage).toEqual({ alt: 'A bowl of lamb ragu', processedAt: coverTs })
      expect(body.steps[0].image).toEqual({ alt: 'seared lamb', processedAt: step1Ts })
    })

    // AC 8: imageStatus is stripped from every response body.
    describe('imageStatus is stripped from every response body', () => {
      it('PATCH /recipes/{id} strips imageStatus', async () => {
        const oldItem = recipeWithImageStatus({ authorId: 'contributor-user-id' })
        ddbMock.on(GetCommand).resolves({ Item: oldItem })
        ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

        const result = await handler(makeEvent({
          routeKey: 'PATCH /recipes/{id}',
          rawPath: '/recipes/recipe-uuid-1',
          pathParameters: { id: 'recipe-uuid-1' },
          headers: { authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ title: 'Updated Title' }),
        }))

        expect(result.statusCode).toBe(200)
        expect(result.body).not.toContain('imageStatus')
        const body = JSON.parse(result.body as string)
        expect(body).not.toHaveProperty('imageStatus')
      })
    })

  })

  describe('PATCH /recipes/{id} — imageStatus REMOVE on swap and processedAt body strip', () => {
    const slug = 'recipe-slug'
    const stepIdA = 'a0000000-0000-4000-8000-000000000001'
    const stepIdB = 'a0000000-0000-4000-8000-000000000002'
    const stepIdC = 'a0000000-0000-4000-8000-000000000003'
    const coverKey = `recipes/${slug}/cover`
    const stepAKey = `recipes/${slug}/step-${stepIdA}`
    const stepBKey = `recipes/${slug}/step-${stepIdB}`
    const stepCKey = `recipes/${slug}/step-${stepIdC}`

    it('step-image drop REMOVEs imageStatus entries for dropped stepIds only, preserving kept stepIds', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        coverImage: { alt: 'Cover alt' },
        steps: [
          { stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a' } },
          { stepId: stepIdB, order: 2, text: 'B', image: { alt: 'b' } },
          { stepId: stepIdC, order: 3, text: 'C', image: { alt: 'c' } },
        ],
        imageStatus: {
          [coverKey]: 1_745_000_000_000,
          [stepAKey]: 1_745_000_000_001,
          [stepBKey]: 1_745_000_000_002,
          [stepCKey]: 1_745_000_000_003,
        },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })
      s3Mock.on(DeleteObjectsCommand).resolves({})

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          steps: [
            { stepId: stepIdC, order: 1, text: 'C', image: { alt: 'c' } },
          ],
        }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      const expr = input.UpdateExpression as string
      const names = input.ExpressionAttributeNames as Record<string, string>

      expect(expr).toMatch(/\bREMOVE\b/)

      const removeSegmentMatch = expr.match(/REMOVE\s+(.+)$/)
      expect(removeSegmentMatch).not.toBeNull()
      const removeSegment = removeSegmentMatch![1]
      const placeholderMatches = Array.from(removeSegment.matchAll(/imageStatus\.(#[a-zA-Z0-9_]+)/g))
      const removedKeys = placeholderMatches.map((m) => names[m[1]])

      expect(removedKeys).toContain(stepAKey)
      expect(removedKeys).toContain(stepBKey)
      expect(removedKeys).not.toContain(stepCKey)
      expect(removedKeys).not.toContain(coverKey)
      expect(removedKeys).toHaveLength(2)
    })

    it('strips client-supplied processedAt from coverImage and step.image before the UpdateCommand runs', async () => {
      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        coverImage: { alt: 'Old cover alt' },
        steps: [{ stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a' } }],
        imageStatus: { [coverKey]: 1_745_000_000_000, [stepAKey]: 1_745_000_000_001 },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          coverImage: { alt: 'Cover alt', processedAt: 9_999_999_999_999 },
          steps: [
            { stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a', processedAt: 9_999_999_999_998 } },
          ],
        }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      const values = input.ExpressionAttributeValues as Record<string, unknown>

      expect(Object.keys(values)).not.toContain(':processedAt')

      const coverValue = values[':coverImage'] as Record<string, unknown> | undefined
      expect(coverValue).toBeDefined()
      expect(coverValue).not.toHaveProperty('processedAt')
      expect(coverValue).toEqual({ alt: 'Cover alt' })

      const stepsValue = values[':steps'] as Array<{ image?: Record<string, unknown> }> | undefined
      expect(stepsValue).toBeDefined()
      expect(stepsValue).toHaveLength(1)
      const stepImage = stepsValue![0].image
      expect(stepImage).toBeDefined()
      expect(stepImage).not.toHaveProperty('processedAt')
      expect(stepImage).toEqual({ alt: 'a' })
    })
  })

  describe('PATCH /recipes/{id} — cover-image removal cleanup', () => {
    it('PATCH coverImage: null deletes the three slug-derived cover variants and REMOVEs the matching imageStatus entry', async () => {
      const slug = 'beans-on-toast'
      const coverKey = `recipes/${slug}/cover`

      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        coverImage: { alt: 'Beans on toast' },
        imageStatus: { [coverKey]: 1_745_000_000_000 },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })
      s3Mock.on(DeleteObjectsCommand).resolves({})

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ coverImage: null }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      // S3: the three cover variants must be scheduled for deletion under the slug-derived key.
      const deleteCalls = s3Mock.commandCalls(DeleteObjectsCommand)
      expect(deleteCalls).toHaveLength(1)
      const deletedKeys = (deleteCalls[0].args[0].input.Delete?.Objects ?? []).map((o) => o.Key)
      expect(deletedKeys).toEqual(expect.arrayContaining([
        `recipes/${slug}/cover-thumb.webp`,
        `recipes/${slug}/cover-medium.webp`,
        `recipes/${slug}/cover-full.webp`,
      ]))
      expect(deletedKeys).toHaveLength(3)

      // DDB: the UpdateExpression must REMOVE imageStatus.#<key> for the cover key.
      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      const expr = input.UpdateExpression as string
      const names = input.ExpressionAttributeNames as Record<string, string>

      expect(expr).toMatch(/\bREMOVE\b/)
      const removeMatch = expr.match(/REMOVE\s+imageStatus\.(#[a-zA-Z0-9_]+)/)
      expect(removeMatch).not.toBeNull()
      const placeholder = removeMatch![1]
      expect(names[placeholder]).toBe(coverKey)
    })
  })

  describe('PATCH /recipes/{id} — step drop and reorder cleanup', () => {
    it('PATCH that drops a step deletes that step\'s slug+stepId-derived variants and REMOVEs the matching imageStatus entry', async () => {
      const slug = 'beans-on-toast'
      const stepIdA = 'a0000000-0000-4000-8000-000000000001'
      const stepIdB = 'a0000000-0000-4000-8000-000000000002'
      const stepAKey = `recipes/${slug}/step-${stepIdA}`
      const stepBKey = `recipes/${slug}/step-${stepIdB}`

      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        steps: [
          { stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a' } },
          { stepId: stepIdB, order: 2, text: 'B', image: { alt: 'b' } },
        ],
        imageStatus: {
          [stepAKey]: 1_745_000_000_001,
          [stepBKey]: 1_745_000_000_002,
        },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })
      s3Mock.on(DeleteObjectsCommand).resolves({})

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        // Drop stepIdB; keep stepIdA.
        body: JSON.stringify({
          steps: [
            { stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a' } },
          ],
        }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      // S3: only stepB variants are deleted; stepA variants are preserved.
      const deleteCalls = s3Mock.commandCalls(DeleteObjectsCommand)
      expect(deleteCalls).toHaveLength(1)
      const deletedKeys = (deleteCalls[0].args[0].input.Delete?.Objects ?? []).map((o) => o.Key)
      expect(deletedKeys).toEqual(expect.arrayContaining([
        `recipes/${slug}/step-${stepIdB}-thumb.webp`,
        `recipes/${slug}/step-${stepIdB}-medium.webp`,
        `recipes/${slug}/step-${stepIdB}-full.webp`,
      ]))
      expect(deletedKeys).not.toEqual(expect.arrayContaining([
        `recipes/${slug}/step-${stepIdA}-thumb.webp`,
      ]))
      expect(deletedKeys).toHaveLength(3)

      // DDB: REMOVE imageStatus entry for stepB only.
      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const input = updateCalls[0].args[0].input
      const expr = input.UpdateExpression as string
      const names = input.ExpressionAttributeNames as Record<string, string>

      expect(expr).toMatch(/\bREMOVE\b/)
      const removeSegmentMatch = expr.match(/REMOVE\s+(.+)$/)
      expect(removeSegmentMatch).not.toBeNull()
      const placeholderMatches = Array.from(removeSegmentMatch![1].matchAll(/imageStatus\.(#[a-zA-Z0-9_]+)/g))
      const removedKeys = placeholderMatches.map((m) => names[m[1]])
      expect(removedKeys).toEqual([stepBKey])
    })

    it('PATCH that reorders steps (same stepIds, different order) fires no S3 delete and no imageStatus REMOVE', async () => {
      const slug = 'beans-on-toast'
      const stepIdA = 'a0000000-0000-4000-8000-000000000001'
      const stepIdB = 'a0000000-0000-4000-8000-000000000002'
      const stepAKey = `recipes/${slug}/step-${stepIdA}`
      const stepBKey = `recipes/${slug}/step-${stepIdB}`

      const oldItem = publishedRecipeItem({
        id: 'recipe-uuid-1',
        slug,
        authorId: 'contributor-user-id',
        steps: [
          { stepId: stepIdA, order: 1, text: 'A', image: { alt: 'a' } },
          { stepId: stepIdB, order: 2, text: 'B', image: { alt: 'b' } },
        ],
        imageStatus: {
          [stepAKey]: 1_745_000_000_001,
          [stepBKey]: 1_745_000_000_002,
        },
      })
      ddbMock.on(GetCommand).resolves({ Item: oldItem })
      ddbMock.on(UpdateCommand).resolves({ Attributes: oldItem })

      const event = makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        // Same stepIds, swapped order — pure reorder.
        body: JSON.stringify({
          steps: [
            { stepId: stepIdB, order: 1, text: 'B', image: { alt: 'b' } },
            { stepId: stepIdA, order: 2, text: 'A', image: { alt: 'a' } },
          ],
        }),
      })

      const result = await handler(event)

      expect(result.statusCode).toBe(200)

      expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0)

      const updateCalls = ddbMock.commandCalls(UpdateCommand)
      expect(updateCalls).toHaveLength(1)
      const expr = updateCalls[0].args[0].input.UpdateExpression as string
      // Must NOT contain a REMOVE clause targeting any imageStatus entry.
      expect(expr).not.toMatch(/REMOVE\s+[^]*imageStatus\./)
    })
  })

  describe('PATCH /recipes/{id} — stepId validation', () => {
    function patchEvent(body: unknown) {
      return makeEvent({
        routeKey: 'PATCH /recipes/{id}',
        rawPath: '/recipes/recipe-uuid-1',
        pathParameters: { id: 'recipe-uuid-1' },
        headers: { authorization: `Bearer ${adminToken}` },
        body: JSON.stringify(body),
      })
    }

    it('returns 400 invalid_stepId when a step in the patch body has no stepId', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({
          id: 'recipe-uuid-1',
          slug: 'beans-on-toast',
          authorId: 'contributor-user-id',
        }),
      })

      const result = await handler(patchEvent({
        steps: [{ instructions: 'Boil water', order: 1 }],
      }))

      expect(result.statusCode).toBe(400)
      const body = JSON.parse(result.body as string)
      expect(body.error).toBe('invalid_stepId')
      // No write should happen on validation failure.
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it('returns 400 invalid_stepId when a step has a stepId that is not a valid UUID', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({
          id: 'recipe-uuid-1',
          slug: 'beans-on-toast',
          authorId: 'contributor-user-id',
        }),
      })

      const result = await handler(patchEvent({
        steps: [{ stepId: 'not-a-uuid', order: 1, text: 'Boil water', image: { alt: 'a' } }],
      }))

      expect(result.statusCode).toBe(400)
      const body = JSON.parse(result.body as string)
      expect(body.error).toBe('invalid_stepId')
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
    })

    it('returns 400 duplicate_stepId when two steps in the patch body share the same stepId', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: publishedRecipeItem({
          id: 'recipe-uuid-1',
          slug: 'beans-on-toast',
          authorId: 'contributor-user-id',
        }),
      })

      const sharedStepId = '9d904a59-e83f-43b8-9f40-fbdb3008974c'

      const result = await handler(patchEvent({
        steps: [
          { stepId: sharedStepId, order: 1, text: 'Boil water', image: { alt: 'a' } },
          { stepId: sharedStepId, order: 2, text: 'Add tea', image: { alt: 'b' } },
        ],
      }))

      expect(result.statusCode).toBe(400)
      const body = JSON.parse(result.body as string)
      expect(body.error).toBe('duplicate_stepId')
      expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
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
