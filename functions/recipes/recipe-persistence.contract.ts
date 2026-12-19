import { coverImageOf } from './recipe-image'
import type { Precondition, RecipePersistence, RecipeRow } from './recipe-persistence'

export const CONTRACT_PAGE_SIZE = 2

export type PersistenceSetup = (rows: readonly RecipeRow[]) => Promise<RecipePersistence>

const PAST_TTL = 1_000_000
const NOW_SECONDS = 2_000_000
const FUTURE_TTL = 3_000_000
const live = { kind: 'live', nowSeconds: NOW_SECONDS } as const
const expiredDraft = { kind: 'expired_draft', nowSeconds: NOW_SECONDS } as const

function row(id: string, overrides: Record<string, unknown> = {}): RecipeRow {
  return {
    id,
    slug: `slug-${id}`,
    title: `Recipe ${id}`,
    status: 'published',
    authorId: 'author-1',
    tags: ['Italian'],
    createdAt: new Date(Date.UTC(2026, 0, 1) + Number(id) * 60_000).toISOString(),
    ...overrides,
  }
}

const manyRows = (count: number, overrides: Record<string, unknown> = {}): RecipeRow[] =>
  Array.from({ length: count }, (_, index) => row(String(index + 1), overrides))

const ids = (recipes: ReadonlyArray<{ id: string }>): string[] => recipes.map((recipe) => recipe.id)

export function describeRecipePersistenceContract(name: string, setup: PersistenceSetup): void {
  describe(`${name} recipe persistence contract`, () => {
    it('gets a recipe by id, with its tags as an array', async () => {
      const persistence = await setup([row('1', { tags: ['Italian', 'Slow Cook'] })])

      expect(await persistence.getById('1')).toEqual(expect.objectContaining({ id: '1', tags: ['Italian', 'Slow Cook'] }))
    })

    it('returns nothing for a missing id', async () => {
      const persistence = await setup([])

      expect(await persistence.getById('missing')).toBeUndefined()
    })

    it('returns every holder of a slug, past one page', async () => {
      const persistence = await setup([...manyRows(CONTRACT_PAGE_SIZE + 1, { slug: 'shared' }), row('9')])

      const holders = await persistence.findBySlug('shared')

      expect(ids(holders).sort()).toEqual(['1', '2', '3'])
      expect(holders[0]).toEqual(expect.objectContaining({ title: expect.any(String) }))
    })

    it('queries by status past one page, newest first', async () => {
      const persistence = await setup([...manyRows(CONTRACT_PAGE_SIZE * 2 + 1), row('8', { status: 'draft' })])

      expect(ids(await persistence.queryByStatus('published'))).toEqual(['5', '4', '3', '2', '1'])
    })

    it('queries by author past one page, newest first', async () => {
      const persistence = await setup([...manyRows(CONTRACT_PAGE_SIZE * 2 + 1), row('8', { authorId: 'author-2' })])

      expect(ids(await persistence.queryByAuthor('author-1'))).toEqual(['5', '4', '3', '2', '1'])
    })

    it('reads the tags of Published Recipes past one page', async () => {
      const persistence = await setup([...manyRows(CONTRACT_PAGE_SIZE * 2 + 1), row('8', { status: 'draft', tags: ['Vegan'] })])

      const tags = await persistence.publishedTags()

      expect(tags).toHaveLength(5)
      expect(tags.flat()).not.toContain('Vegan')
    })

    it('still returns expired Drafts, leaving the filtering to the store', async () => {
      const persistence = await setup([row('1', { status: 'draft', ttl: PAST_TTL })])

      expect(await persistence.getById('1')).toEqual(expect.objectContaining({ ttl: PAST_TTL }))
      expect(ids(await persistence.queryByStatus('draft'))).toEqual(['1'])
      expect(ids(await persistence.findBySlug('slug-1'))).toEqual(['1'])
    })

    describe('commit', () => {
      it('creates a row when the id is absent', async () => {
        const persistence = await setup([])

        const result = await persistence.commit('1', { set: { slug: 'new', status: 'draft', tags: ['Vegan'] } }, { kind: 'absent' })

        expect(result).toEqual({ committed: true, recipe: expect.objectContaining({ id: '1', slug: 'new', tags: ['Vegan'] }) })
        expect(await persistence.getById('1')).toEqual(expect.objectContaining({ slug: 'new' }))
      })

      it('refuses to create over an existing row', async () => {
        const persistence = await setup([row('1')])

        expect(await persistence.commit('1', { set: { title: 'Overwritten' } }, { kind: 'absent' })).toEqual({ committed: false, reason: 'precondition_failed' })
        expect(await persistence.getById('1')).toEqual(expect.objectContaining({ title: 'Recipe 1' }))
      })

      it('sets and removes attributes on a live row, returning the new recipe', async () => {
        const persistence = await setup([row('1', { status: 'draft', ttl: FUTURE_TTL })])

        const result = await persistence.commit('1', { set: { status: 'published' }, remove: ['ttl'] }, live)

        expect(result).toEqual(
          expect.objectContaining({ committed: true, recipe: expect.objectContaining({ id: '1', status: 'published', title: 'Recipe 1' }) }),
        )
        expect(result.committed && result.recipe).not.toHaveProperty('ttl')
        expect(await persistence.getById('1')).not.toHaveProperty('ttl')
      })

      it.each<[string, RecipeRow[]]>([
        ['a missing row', []],
        ['an expired Draft', [row('1', { status: 'draft', ttl: PAST_TTL })]],
      ])('refuses a live-only commit to %s', async (_, rows) => {
        const persistence = await setup(rows)

        expect(await persistence.commit('1', { set: { title: 'Changed' } }, live)).toEqual({ committed: false, reason: 'precondition_failed' })
        expect((await persistence.getById('1'))?.title).not.toBe('Changed')
      })

      describe('forgetting images', () => {
        const stepId = 'a0000000-0000-4000-8000-000000000001'
        const stepKey = `recipes/slug-1/step-${stepId}`
        const cover = coverImageOf('slug-1')

        it('removes only the forgotten images from imageStatus and returns the recipe as it was before', async () => {
          const persistence = await setup([
            row('1', {
              coverImage: { alt: 'cover' },
              steps: [{ stepId, image: { alt: 'step' } }],
              imageStatus: { 'recipes/slug-1/cover': 100, [stepKey]: 200 },
            }),
          ])

          const result = await persistence.commit('1', { set: { coverImage: null }, forgetImages: [cover] }, live)

          expect(result).toEqual({
            committed: true,
            recipe: expect.objectContaining({ coverImage: null, steps: [{ stepId, image: { alt: 'step', processedAt: 200 } }] }),
            previous: expect.objectContaining({ coverImage: { alt: 'cover', processedAt: 100 } }),
          })
          expect(await persistence.getById('1')).toEqual(
            expect.objectContaining({ coverImage: null, steps: [{ stepId, image: { alt: 'step', processedAt: 200 } }] }),
          )
        })

        it.each<[string, RecipeRow]>([
          ['no imageStatus entry for it', row('1', { imageStatus: {} })],
          ['no imageStatus at all, as on rows created before it existed', row('1')],
        ])('forgets an image with %s', async (_, seeded) => {
          const persistence = await setup([seeded])

          const result = await persistence.commit('1', { set: { title: 'Changed' }, forgetImages: [cover] }, live)

          expect(result).toEqual(expect.objectContaining({ committed: true, recipe: expect.objectContaining({ title: 'Changed' }) }))
        })
      })

      describe('under the Slug Lock', () => {
        const unlocked = { kind: 'slug_unlocked', nowSeconds: NOW_SECONDS, slug: 'slug-1' } as const
        const processed = { 'recipes/slug-1/cover': 100 }

        it.each<[string, RecipeRow]>([
          ['no imageStatus', row('1')],
          ['an empty imageStatus', row('1', { imageStatus: {} })],
        ])('changes the slug of a row with %s', async (_, seeded) => {
          const persistence = await setup([seeded])

          const result = await persistence.commit('1', { set: { slug: 'renamed' } }, unlocked)

          expect(result).toEqual(expect.objectContaining({ committed: true, recipe: expect.objectContaining({ slug: 'renamed' }) }))
          expect((await persistence.getById('1'))?.slug).toBe('renamed')
        })

        it.each<[string, RecipeRow[], string]>([
          ['a processed image', [row('1', { imageStatus: processed })], 'slug_locked'],
          ['a processed image and a different slug', [row('1', { slug: 'moved', imageStatus: processed })], 'slug_locked'],
          ['a different slug', [row('1', { slug: 'moved' })], 'precondition_failed'],
          ['an expired Draft', [row('1', { status: 'draft', ttl: PAST_TTL })], 'precondition_failed'],
          ['a missing row', [], 'precondition_failed'],
        ])('refuses a row with %s, giving the reason', async (_, rows, reason) => {
          const persistence = await setup(rows)

          expect(await persistence.commit('1', { set: { slug: 'renamed' } }, unlocked)).toEqual({ committed: false, reason })
          expect((await persistence.getById('1'))?.slug).not.toBe('renamed')
        })
      })
    })

    describe('delete a row', () => {
      it.each<[string, RecipeRow, Precondition, boolean]>([
        ['an expired Draft, if it is still an expired Draft', row('1', { status: 'draft', ttl: PAST_TTL }), expiredDraft, true],
        ['a live Draft, if it is an expired Draft', row('1', { status: 'draft', ttl: FUTURE_TTL }), expiredDraft, false],
        ['a Published Recipe, if it is an expired Draft', row('1', { ttl: PAST_TTL }), expiredDraft, false],
        ['a live recipe, if it is live', row('1'), live, true],
        ['an expired Draft, if it is live', row('1', { status: 'draft', ttl: PAST_TTL }), live, false],
      ])('deleting %s', async (_, seeded, precondition, deleted) => {
        const persistence = await setup([seeded])

        expect(await persistence.deleteRow('1', precondition)).toBe(deleted)
        expect(await persistence.getById('1')).toEqual(deleted ? undefined : expect.objectContaining({ id: '1' }))
      })

      it.each<[string, Precondition]>([
        ['expired_draft', expiredDraft],
        ['live', live],
      ])('refuses a missing row under %s', async (_, precondition) => {
        const persistence = await setup([])

        expect(await persistence.deleteRow('1', precondition)).toBe(false)
      })
    })
  })
}
