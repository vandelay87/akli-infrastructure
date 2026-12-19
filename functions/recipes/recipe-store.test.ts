import type { RecipeRow } from './recipe-persistence'
import { createInMemoryRecipePersistence } from './recipe-persistence-memory'
import { createRecipeStore } from './recipe-store'

const NOW = new Date('2026-12-19T12:00:00Z')
const NOW_SECONDS = NOW.getTime() / 1000

function row(overrides: Record<string, unknown> = {}): RecipeRow {
  return {
    id: 'recipe-1',
    slug: 'lamb-ragu',
    title: 'Lamb Ragu',
    status: 'published',
    authorId: 'author-1',
    tags: ['Italian'],
    createdAt: '2026-04-08T12:00:00Z',
    ...overrides,
  }
}

const draft = (overrides: Record<string, unknown> = {}) =>
  row({ status: 'draft', ttl: NOW_SECONDS + 60, ...overrides })

const expiredDraft = (overrides: Record<string, unknown> = {}) =>
  row({ status: 'draft', ttl: NOW_SECONDS - 1, ...overrides })

function storeWith(...rows: RecipeRow[]) {
  return createRecipeStore({ persistence: createInMemoryRecipePersistence(rows), clock: () => NOW })
}

describe('Recipe store reads', () => {
  describe('get by id', () => {
    it('returns a live Draft', async () => {
      const store = storeWith(draft())

      const result = await store.getById('recipe-1')

      expect(result).toEqual({ outcome: 'ok', recipe: expect.objectContaining({ id: 'recipe-1', status: 'draft' }) })
    })

    it('returns not_found for a missing recipe', async () => {
      expect(await storeWith().getById('missing')).toEqual({ outcome: 'not_found' })
    })

    it('returns not_found for an expired Draft', async () => {
      expect(await storeWith(expiredDraft()).getById('recipe-1')).toEqual({ outcome: 'not_found' })
    })

    it('treats a Draft whose expiry is exactly now as expired', async () => {
      expect(await storeWith(draft({ ttl: NOW_SECONDS })).getById('recipe-1')).toEqual({ outcome: 'not_found' })
    })
  })

  describe('get a Published Recipe by slug', () => {
    it('returns the Published Recipe holding the slug', async () => {
      const result = await storeWith(row()).getPublishedBySlug('lamb-ragu')

      expect(result).toEqual({ outcome: 'ok', recipe: expect.objectContaining({ id: 'recipe-1' }) })
    })

    it('returns not_found when only a Draft holds the slug', async () => {
      expect(await storeWith(draft()).getPublishedBySlug('lamb-ragu')).toEqual({ outcome: 'not_found' })
    })

    it('finds the Published Recipe when an expired Draft also holds the slug', async () => {
      const store = storeWith(expiredDraft({ id: 'old-draft' }), row({ id: 'published' }))

      const result = await store.getPublishedBySlug('lamb-ragu')

      expect(result).toEqual({ outcome: 'ok', recipe: expect.objectContaining({ id: 'published' }) })
    })

    it('returns not_found for an unknown slug', async () => {
      expect(await storeWith(row()).getPublishedBySlug('other')).toEqual({ outcome: 'not_found' })
    })
  })

  describe('lists', () => {
    it('lists Published Recipes newest first', async () => {
      const store = storeWith(
        row({ id: 'older', createdAt: '2026-01-01T00:00:00Z' }),
        row({ id: 'newer', createdAt: '2026-02-01T00:00:00Z' }),
        draft({ id: 'a-draft' }),
      )

      const recipes = await store.listPublished()

      expect(recipes.map((r) => r.id)).toEqual(['newer', 'older'])
    })

    it('admin list holds Published Recipes then live Drafts, leaving out expired Drafts', async () => {
      const store = storeWith(row({ id: 'published' }), draft({ id: 'live-draft' }), expiredDraft({ id: 'expired-draft' }))

      const recipes = await store.listForAdmin()

      expect(recipes.map((r) => r.id)).toEqual(['published', 'live-draft'])
    })

    it("lists an author's recipes, leaving out their expired Drafts and other authors' recipes", async () => {
      const store = storeWith(
        row({ id: 'mine' }),
        draft({ id: 'my-draft' }),
        expiredDraft({ id: 'my-expired-draft' }),
        row({ id: 'theirs', authorId: 'author-2' }),
      )

      const recipes = await store.listByAuthor('author-1')

      expect(recipes.map((r) => r.id).sort()).toEqual(['mine', 'my-draft'])
    })
  })

  describe('tag counts', () => {
    it('counts the tags of Published Recipes only, sorted by tag', async () => {
      const store = storeWith(
        row({ id: '1', tags: ['Italian', 'Slow Cook'] }),
        row({ id: '2', tags: ['Italian'] }),
        draft({ id: '3', tags: ['Vegan'] }),
      )

      expect(await store.tagCounts()).toEqual([
        { tag: 'Italian', count: 2 },
        { tag: 'Slow Cook', count: 1 },
      ])
    })
  })

  describe('processed images', () => {
    it("composes each processed image's processedAt and leaves imageStatus out", async () => {
      const stepId = 'a0000000-0000-4000-8000-000000000001'
      const store = storeWith(
        row({
          coverImage: { alt: 'cover' },
          steps: [{ stepId, image: { alt: 'step' } }],
          imageStatus: { 'recipes/lamb-ragu/cover': 100, [`recipes/lamb-ragu/step-${stepId}`]: 0 },
        }),
      )

      const result = await store.getById('recipe-1')

      expect(result).toEqual({
        outcome: 'ok',
        recipe: expect.objectContaining({
          coverImage: { alt: 'cover', processedAt: 100 },
          steps: [{ stepId, image: { alt: 'step', processedAt: 0 } }],
        }),
      })
      expect(result.outcome === 'ok' && result.recipe).not.toHaveProperty('imageStatus')
    })
  })
})
