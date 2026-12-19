import type { RecipePersistence, RecipeRow } from './recipe-persistence'

export const CONTRACT_PAGE_SIZE = 2

export type PersistenceSetup = (rows: readonly RecipeRow[]) => Promise<RecipePersistence>

const PAST_TTL = 1_000_000

function row(id: string, overrides: Record<string, unknown> = {}): RecipeRow {
  return {
    id,
    slug: `slug-${id}`,
    title: `Recipe ${id}`,
    status: 'published',
    authorId: 'author-1',
    tags: ['Italian'],
    createdAt: `2026-01-${id.padStart(2, '0')}T00:00:00Z`,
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
  })
}
