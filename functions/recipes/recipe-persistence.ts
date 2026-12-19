import { coverImageOf, processedKey, stepImageOf, type RecipeImage } from './recipe-image'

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

export type Precondition =
  | { readonly kind: 'absent' }
  | { readonly kind: 'live'; readonly nowSeconds: number }
  | { readonly kind: 'expired_draft'; readonly nowSeconds: number }
  | { readonly kind: 'slug_unlocked'; readonly nowSeconds: number; readonly slug: string }

export interface RecipeChange {
  readonly set: RecipeRow
  readonly remove?: readonly string[]
  readonly forgetImages?: readonly RecipeImage[]
}

export type CommitFailure = 'slug_locked' | 'precondition_failed'

export type CommitResult =
  | { readonly committed: true; readonly recipe: Recipe; readonly previous?: Recipe }
  | { readonly committed: false; readonly reason: CommitFailure }

export interface RecipePersistence {
  getById(id: string): Promise<Recipe | undefined>
  findBySlug(slug: string): Promise<Recipe[]>
  queryByStatus(status: RecipeStatus): Promise<Recipe[]>
  queryByAuthor(authorId: string): Promise<Recipe[]>
  publishedTags(): Promise<string[][]>
  commit(id: string, change: RecipeChange, precondition: Precondition): Promise<CommitResult>
  deleteRow(id: string, precondition: Precondition): Promise<boolean>
  deleteImages(images: readonly RecipeImage[]): Promise<void>
  removeImagesOf(slug: string): Promise<void>
}

const isLiveRow = (row: RecipeRow | undefined, nowSeconds: number): boolean =>
  row !== undefined && (typeof row.ttl !== 'number' || row.ttl > nowSeconds)

const hasImageStatusEntry = (row: RecipeRow | undefined): boolean =>
  Object.keys((row?.imageStatus as Record<string, unknown> | undefined) ?? {}).length > 0

export function holds(precondition: Precondition, row: RecipeRow | undefined): boolean {
  switch (precondition.kind) {
    case 'absent':
      return row === undefined
    case 'live':
      return isLiveRow(row, precondition.nowSeconds)
    case 'expired_draft':
      return row?.status === 'draft' && typeof row.ttl === 'number' && row.ttl <= precondition.nowSeconds
    case 'slug_unlocked':
      return isLiveRow(row, precondition.nowSeconds) && row?.slug === precondition.slug && !hasImageStatusEntry(row)
  }
}

export function applyChange(id: string, row: RecipeRow | undefined, { set, remove = [], forgetImages = [] }: RecipeChange): RecipeRow {
  const next: Record<string, unknown> = { ...row, ...set, id }
  for (const attribute of remove) delete next[attribute]
  if (forgetImages.length > 0 && next.imageStatus) {
    const imageStatus = { ...(next.imageStatus as Record<string, unknown>) }
    for (const image of forgetImages) delete imageStatus[processedKey(image)]
    next.imageStatus = imageStatus
  }
  return next
}

export function commitFailure(precondition: Precondition, row: RecipeRow | undefined): CommitFailure {
  return precondition.kind === 'slug_unlocked' && hasImageStatusEntry(row) ? 'slug_locked' : 'precondition_failed'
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
