import { uploadKey, type RecipeImage } from "./recipe-image";
import {
  applyChange,
  commitFailure,
  holds,
  recipeFromRow,
  tagsOf,
  type RecipePersistence,
  type RecipeRow,
  type RecipeStatus,
} from "./recipe-persistence";

const createdAtOf = (row: RecipeRow): string =>
  typeof row.createdAt === "string" ? row.createdAt : "";

const newestFirst = (a: RecipeRow, b: RecipeRow): number =>
  createdAtOf(b).localeCompare(createdAtOf(a));

const idOf = (row: RecipeRow): string => {
  if (typeof row.id !== "string") throw new Error("A recipe row has no id");
  return row.id;
};

export interface InMemoryRecipePersistence extends RecipePersistence {
  readonly rows: ReadonlyMap<string, RecipeRow>;
  readonly deletedImages: readonly RecipeImage[];
}

export const createInMemoryRecipePersistence = (
  seed: readonly RecipeRow[] = [],
): InMemoryRecipePersistence => {
  const rows = new Map<string, RecipeRow>(seed.map((row) => [idOf(row), row]));
  const deletedImages: RecipeImage[] = [];

  const where = (match: (row: RecipeRow) => boolean): RecipeRow[] =>
    [...rows.values()].filter(match);

  return {
    rows,
    deletedImages,

    getById(id) {
      const row = rows.get(id);
      return Promise.resolve(row ? recipeFromRow(row) : undefined);
    },

    findBySlug(slug) {
      return Promise.resolve(where((row) => row.slug === slug).map(recipeFromRow));
    },

    queryByStatus(status: RecipeStatus) {
      return Promise.resolve(
        where((row) => row.status === status)
          .sort(newestFirst)
          .map(recipeFromRow),
      );
    },

    queryByAuthor(authorId) {
      return Promise.resolve(
        where((row) => row.authorId === authorId)
          .sort(newestFirst)
          .map(recipeFromRow),
      );
    },

    publishedTags() {
      return Promise.resolve(
        where((row) => row.status === "published").map((row) => tagsOf(row.tags)),
      );
    },

    commit(id, change, precondition) {
      const current = rows.get(id);
      if (!holds(precondition, current))
        return Promise.resolve({
          committed: false,
          reason: commitFailure(precondition, current),
        });
      const next = applyChange(id, current, change);
      rows.set(id, next);
      return Promise.resolve({
        committed: true,
        recipe: recipeFromRow(next),
        ...(current ? { previous: recipeFromRow(current) } : {}),
      });
    },

    deleteRow(id, precondition) {
      if (!holds(precondition, rows.get(id))) return Promise.resolve(false);
      rows.delete(id);
      return Promise.resolve(true);
    },

    deleteImages(images) {
      deletedImages.push(...images);
      return Promise.resolve();
    },

    presignUpload(image, expiresInSeconds) {
      return Promise.resolve(`memory://${uploadKey(image)}?expiresIn=${expiresInSeconds}`);
    },
  };
};
