import { randomUUID } from 'node:crypto'
import type { Recipe, RecipePersistence } from './recipe-persistence'

export type Clock = () => Date

export type ReadOutcome = { readonly outcome: 'ok'; readonly recipe: Recipe } | { readonly outcome: 'not_found' }

export type CreateOutcome = { readonly outcome: 'ok'; readonly recipe: Recipe } | { readonly outcome: 'slug_taken' }

export interface NewRecipe {
  readonly slug?: string
  readonly author: { readonly id: string; readonly name: string }
}

export interface PublishErrors {
  title?: string
  intro?: string
  coverImage?: { alt?: string; processedAt?: string }
  ingredients?: string
  steps?: string
  stepImages?: Array<{ order: number; processedAt: string }>
}

export type PublishOutcome = ReadOutcome | { readonly outcome: 'invalid'; readonly errors: PublishErrors }

export type DeleteOutcome = { readonly outcome: 'ok' } | { readonly outcome: 'not_found' }

export interface TagCount {
  readonly tag: string
  readonly count: number
}

export interface RecipeStore {
  getById(id: string): Promise<ReadOutcome>
  getPublishedBySlug(slug: string): Promise<ReadOutcome>
  listPublished(): Promise<Recipe[]>
  listForAdmin(): Promise<Recipe[]>
  listByAuthor(authorId: string): Promise<Recipe[]>
  tagCounts(): Promise<TagCount[]>
  create(recipe: NewRecipe): Promise<CreateOutcome>
  publish(id: string): Promise<PublishOutcome>
  unpublish(id: string): Promise<ReadOutcome>
  delete(id: string): Promise<DeleteOutcome>
}

export interface RecipeStoreDeps {
  readonly persistence: RecipePersistence
  readonly clock: Clock
}

const NOT_FOUND: ReadOutcome = { outcome: 'not_found' }

export const DRAFT_EXPIRY_SECONDS = 30 * 24 * 60 * 60

const isBlank = (value: unknown): boolean => typeof value !== 'string' || value.trim().length === 0

function publishErrors(recipe: Recipe): PublishErrors {
  const errors: PublishErrors = {}
  if (isBlank(recipe.title)) errors.title = 'title is required'
  if (isBlank(recipe.intro)) errors.intro = 'intro is required'

  if (isBlank(recipe.coverImage?.alt)) errors.coverImage = { alt: 'coverImage.alt is required' }
  else if (recipe.coverImage?.processedAt === undefined) errors.coverImage = { processedAt: 'Cover image still processing' }

  if (!Array.isArray(recipe.ingredients) || recipe.ingredients.length === 0) errors.ingredients = 'At least one ingredient is required'

  const steps = Array.isArray(recipe.steps) ? recipe.steps : []
  if (steps.length === 0) {
    errors.steps = 'At least one step is required'
    return errors
  }
  if (steps.some((step) => isBlank(step.text))) errors.steps = 'Every step must have non-empty text'

  const stepImages = steps
    .filter((step) => step.image && typeof step.stepId === 'string' && step.image.processedAt === undefined)
    .map((step) => ({ order: typeof step.order === 'number' ? step.order : 0, processedAt: 'Step image still processing' }))
  if (stepImages.length > 0) errors.stepImages = stepImages

  return errors
}

export function createRecipeStore({ persistence, clock }: RecipeStoreDeps): RecipeStore {
  const nowSeconds = (): number => clock().getTime() / 1000
  const freshExpiry = (): number => Math.floor(nowSeconds()) + DRAFT_EXPIRY_SECONDS
  const isLive = (recipe: Recipe): boolean => typeof recipe.ttl !== 'number' || recipe.ttl > nowSeconds()
  const live = (recipes: Recipe[]): Recipe[] => recipes.filter(isLive)
  const found = (recipe: Recipe | undefined): ReadOutcome => (recipe && isLive(recipe) ? { outcome: 'ok', recipe } : NOT_FOUND)

  async function claimSlug(slug: string): Promise<boolean> {
    const holders = await persistence.findBySlug(slug)
    if (holders.some(isLive)) return false
    for (const expired of holders) {
      if (!(await persistence.deleteRow(expired.id, { kind: 'expired_draft', nowSeconds: nowSeconds() }))) return false
    }
    return true
  }

  return {
    async getById(id) {
      return found(await persistence.getById(id))
    },

    async getPublishedBySlug(slug) {
      const holders = await persistence.findBySlug(slug)
      return found(holders.find((recipe) => recipe.status === 'published' && isLive(recipe)))
    },

    async listPublished() {
      return live(await persistence.queryByStatus('published'))
    },

    async listForAdmin() {
      const [published, drafts] = await Promise.all([persistence.queryByStatus('published'), persistence.queryByStatus('draft')])
      return live([...published, ...drafts])
    },

    async listByAuthor(authorId) {
      return live(await persistence.queryByAuthor(authorId))
    },

    async tagCounts() {
      const counts = new Map<string, number>()
      for (const tags of await persistence.publishedTags()) {
        for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
      return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag))
    },

    async create({ slug, author }) {
      const id = randomUUID()
      const claimed = slug ?? `draft-${id.slice(0, 8)}`
      if (!(await claimSlug(claimed))) return { outcome: 'slug_taken' }
      const now = clock().toISOString()
      const result = await persistence.commit(
        id,
        {
          set: {
            slug: claimed,
            status: 'draft',
            ttl: freshExpiry(),
            title: '',
            intro: '',
            ingredients: [],
            steps: [],
            imageStatus: {},
            authorId: author.id,
            authorName: author.name,
            createdAt: now,
            updatedAt: now,
          },
        },
        { kind: 'absent' },
      )
      if (!result.committed) throw new Error(`Recipe ${id} already exists`)
      return { outcome: 'ok', recipe: result.recipe }
    },

    async publish(id) {
      const current = found(await persistence.getById(id))
      if (current.outcome === 'not_found') return current
      const errors = publishErrors(current.recipe)
      if (Object.keys(errors).length > 0) return { outcome: 'invalid', errors }
      if (current.recipe.status === 'published') return current

      const result = await persistence.commit(
        id,
        { set: { status: 'published', updatedAt: clock().toISOString() }, remove: ['ttl'] },
        { kind: 'live', nowSeconds: nowSeconds() },
      )
      return result.committed ? { outcome: 'ok', recipe: result.recipe } : NOT_FOUND
    },

    async unpublish(id) {
      const current = found(await persistence.getById(id))
      if (current.outcome === 'not_found' || current.recipe.status === 'draft') return current

      const result = await persistence.commit(
        id,
        { set: { status: 'draft', ttl: freshExpiry(), updatedAt: clock().toISOString() } },
        { kind: 'live', nowSeconds: nowSeconds() },
      )
      return result.committed ? { outcome: 'ok', recipe: result.recipe } : NOT_FOUND
    },

    async delete(id) {
      const current = found(await persistence.getById(id))
      if (current.outcome === 'not_found') return current
      if (!(await persistence.deleteRow(id, { kind: 'live', nowSeconds: nowSeconds() }))) return NOT_FOUND
      if (current.recipe.slug) await persistence.removeImagesOf(current.recipe.slug)
      return { outcome: 'ok' }
    },
  }
}
