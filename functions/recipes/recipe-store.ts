import type { Recipe, RecipePersistence } from './recipe-persistence'

export type Clock = () => Date

export type ReadOutcome = { readonly outcome: 'ok'; readonly recipe: Recipe } | { readonly outcome: 'not_found' }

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
}

export interface RecipeStoreDeps {
  readonly persistence: RecipePersistence
  readonly clock: Clock
}

const NOT_FOUND: ReadOutcome = { outcome: 'not_found' }

export function createRecipeStore({ persistence, clock }: RecipeStoreDeps): RecipeStore {
  const isLive = (recipe: Recipe): boolean => typeof recipe.ttl !== 'number' || recipe.ttl > clock().getTime() / 1000
  const live = (recipes: Recipe[]): Recipe[] => recipes.filter(isLive)
  const found = (recipe: Recipe | undefined): ReadOutcome => (recipe && isLive(recipe) ? { outcome: 'ok', recipe } : NOT_FOUND)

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
  }
}
