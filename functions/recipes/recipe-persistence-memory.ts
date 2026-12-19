import { uploadKey, type RecipeImage } from './recipe-image'
import { applyChange, commitFailure, holds, recipeFromRow, tagsOf, type RecipePersistence, type RecipeRow, type RecipeStatus } from './recipe-persistence'

const newestFirst = (a: RecipeRow, b: RecipeRow): number => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))

export interface InMemoryRecipePersistence extends RecipePersistence {
  readonly rows: ReadonlyMap<string, RecipeRow>
  readonly slugsWithImagesRemoved: readonly string[]
  readonly deletedImages: readonly RecipeImage[]
}

export function createInMemoryRecipePersistence(seed: readonly RecipeRow[] = []): InMemoryRecipePersistence {
  const rows = new Map<string, RecipeRow>(seed.map((row) => [row.id as string, row]))
  const slugsWithImagesRemoved: string[] = []
  const deletedImages: RecipeImage[] = []

  const where = (match: (row: RecipeRow) => boolean): RecipeRow[] => [...rows.values()].filter(match)

  return {
    rows,
    slugsWithImagesRemoved,
    deletedImages,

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

    async commit(id, change, precondition) {
      const current = rows.get(id)
      if (!holds(precondition, current)) return { committed: false, reason: commitFailure(precondition, current) }
      const next = applyChange(id, current, change)
      rows.set(id, next)
      return { committed: true, recipe: recipeFromRow(next), ...(current ? { previous: recipeFromRow(current) } : {}) }
    },

    async deleteRow(id, precondition) {
      if (!holds(precondition, rows.get(id))) return false
      rows.delete(id)
      return true
    },

    async deleteImages(images) {
      deletedImages.push(...images)
    },

    async presignUpload(image, expiresInSeconds) {
      return `memory://${uploadKey(image)}?expiresIn=${expiresInSeconds}`
    },

    async removeImagesOf(slug) {
      slugsWithImagesRemoved.push(slug)
    },
  }
}
