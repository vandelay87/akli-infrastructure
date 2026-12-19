import { holds, recipeFromRow, tagsOf, type RecipePersistence, type RecipeRow, type RecipeStatus } from './recipe-persistence'

const newestFirst = (a: RecipeRow, b: RecipeRow): number => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))

export interface InMemoryRecipePersistence extends RecipePersistence {
  readonly slugsWithImagesRemoved: readonly string[]
}

export function createInMemoryRecipePersistence(seed: readonly RecipeRow[] = []): InMemoryRecipePersistence {
  const rows = new Map<string, RecipeRow>(seed.map((row) => [row.id as string, row]))
  const slugsWithImagesRemoved: string[] = []

  const where = (match: (row: RecipeRow) => boolean): RecipeRow[] => [...rows.values()].filter(match)

  return {
    slugsWithImagesRemoved,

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

    async commit(id, { set, remove = [] }, precondition) {
      const current = rows.get(id)
      if (!holds(precondition, current)) return { committed: false }
      const next: Record<string, unknown> = { ...current, ...set, id }
      for (const attribute of remove) delete next[attribute]
      rows.set(id, next)
      return { committed: true, recipe: recipeFromRow(next) }
    },

    async deleteRow(id, precondition) {
      if (!holds(precondition, rows.get(id))) return false
      rows.delete(id)
      return true
    },

    async removeImagesOf(slug) {
      slugsWithImagesRemoved.push(slug)
    },
  }
}
