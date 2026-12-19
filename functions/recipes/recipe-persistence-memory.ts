import { recipeFromRow, tagsOf, type RecipePersistence, type RecipeRow, type RecipeStatus } from './recipe-persistence'

const newestFirst = (a: RecipeRow, b: RecipeRow): number => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))

export function createInMemoryRecipePersistence(seed: readonly RecipeRow[] = []): RecipePersistence {
  const rows = new Map<string, RecipeRow>(seed.map((row) => [row.id as string, row]))

  const where = (match: (row: RecipeRow) => boolean): RecipeRow[] => [...rows.values()].filter(match)

  return {
    async getById(id) {
      const row = rows.get(id)
      return row ? recipeFromRow(row) : undefined
    },

    async findBySlug(slug) {
      return where((row) => row.slug === slug).map(recipeFromRow)
    },

    async queryByStatus(status: RecipeStatus) {
      return where((row) => row.status === status).sort(newestFirst).map(recipeFromRow)
    },

    async queryByAuthor(authorId) {
      return where((row) => row.authorId === authorId).sort(newestFirst).map(recipeFromRow)
    },

    async publishedTags() {
      return where((row) => row.status === 'published').map((row) => tagsOf(row.tags))
    },
  }
}
