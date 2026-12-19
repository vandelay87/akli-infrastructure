import { coverImageOf, processedKey, stepImageOf } from './recipe-image'

export type RecipeStatus = 'draft' | 'published'

export type RecipeRow = Readonly<Record<string, unknown>>

export interface RecipeImageRef {
  readonly processedAt?: number
  readonly [attribute: string]: unknown
}

export interface RecipeStep {
  readonly stepId?: string
  readonly image?: RecipeImageRef
  readonly [attribute: string]: unknown
}

export interface Recipe {
  readonly id: string
  readonly slug?: string
  readonly status?: RecipeStatus
  readonly authorId?: string
  readonly ttl?: number
  readonly tags: readonly string[]
  readonly coverImage?: RecipeImageRef
  readonly steps?: readonly RecipeStep[]
  readonly [attribute: string]: unknown
}

export interface RecipePersistence {
  getById(id: string): Promise<Recipe | undefined>
  findBySlug(slug: string): Promise<Recipe[]>
  queryByStatus(status: RecipeStatus): Promise<Recipe[]>
  queryByAuthor(authorId: string): Promise<Recipe[]>
  publishedTags(): Promise<string[][]>
}

export function tagsOf(tags: unknown): string[] {
  if (tags instanceof Set) return Array.from(tags) as string[]
  if (Array.isArray(tags)) return tags as string[]
  if (tags && typeof tags === 'object' && 'wrapperName' in tags && 'values' in tags) {
    return (tags as { values: string[] }).values
  }
  return []
}

export function recipeFromRow(row: RecipeRow): Recipe {
  const { imageStatus, ...rest } = row
  const processed = (imageStatus as Record<string, number> | undefined) ?? {}
  const slug = typeof row.slug === 'string' ? row.slug : undefined
  const coverImage = row.coverImage as RecipeImageRef | undefined

  const coverProcessedAt = slug ? processed[processedKey(coverImageOf(slug))] : undefined

  const steps = Array.isArray(row.steps)
    ? (row.steps as RecipeStep[]).map((step) => {
        if (!slug || typeof step.stepId !== 'string' || !step.image) return step
        const processedAt = processed[processedKey(stepImageOf(slug, step.stepId))]
        return processedAt !== undefined ? { ...step, image: { ...step.image, processedAt } } : step
      })
    : row.steps

  return {
    ...rest,
    id: row.id as string,
    tags: tagsOf(row.tags),
    coverImage: coverImage && coverProcessedAt !== undefined ? { ...coverImage, processedAt: coverProcessedAt } : coverImage,
    steps,
  } as Recipe
}
