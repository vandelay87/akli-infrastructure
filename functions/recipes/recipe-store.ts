import { randomUUID } from "node:crypto";

import {
  coverImageOf,
  isValidSlug,
  isValidStepId,
  stepImageOf,
  type RecipeImage,
  type Slot,
} from "./recipe-image";
import type {
  Precondition,
  Recipe,
  RecipePersistence,
  RecipeRow,
  RecipeStep,
} from "./recipe-persistence";

export type Clock = () => Date;

export type ReadOutcome =
  | { readonly outcome: "ok"; readonly recipe: Recipe }
  | { readonly outcome: "not_found" };

export type CreateOutcome =
  | { readonly outcome: "ok"; readonly recipe: Recipe }
  | { readonly outcome: "slug_taken" };

export interface NewRecipe {
  readonly slug?: string;
  readonly author: { readonly id: string; readonly name: string };
}

export interface PublishErrors {
  title?: string;
  intro?: string;
  coverImage?: { alt?: string; processedAt?: string };
  ingredients?: string;
  steps?: string;
  stepImages?: Array<{ order: number; processedAt: string }>;
}

export type PublishOutcome =
  | ReadOutcome
  | { readonly outcome: "invalid"; readonly errors: PublishErrors };

export type DeleteOutcome = { readonly outcome: "ok" } | { readonly outcome: "not_found" };

export type InvalidFieldCode =
  | "invalid-field"
  | "invalid-slug"
  | "invalid-step-id"
  | "duplicate-step-id";

export type PatchOutcome =
  | ReadOutcome
  | { readonly outcome: "slug_taken" }
  | { readonly outcome: "slug_locked" }
  | { readonly outcome: "conflict" }
  | { readonly outcome: "invalid_field"; readonly code: InvalidFieldCode; readonly field: string };

export type UploadOutcome =
  | { readonly outcome: "ok"; readonly uploadUrl: string }
  | { readonly outcome: "not_found" }
  | { readonly outcome: "step_not_found" }
  | { readonly outcome: "conflict" };

export interface TagCount {
  readonly tag: string;
  readonly count: number;
}

export interface RecipeStore {
  getById(id: string): Promise<ReadOutcome>;
  getPublishedBySlug(slug: string): Promise<ReadOutcome>;
  listPublished(): Promise<Recipe[]>;
  listForAdmin(): Promise<Recipe[]>;
  listByAuthor(authorId: string): Promise<Recipe[]>;
  tagCounts(): Promise<TagCount[]>;
  create(recipe: NewRecipe): Promise<CreateOutcome>;
  patch(id: string, body: Readonly<Record<string, unknown>>): Promise<PatchOutcome>;
  publish(id: string): Promise<PublishOutcome>;
  unpublish(id: string): Promise<ReadOutcome>;
  delete(id: string): Promise<DeleteOutcome>;
  startImageUpload(id: string, slot: Slot): Promise<UploadOutcome>;
  markImageProcessed(image: RecipeImage): Promise<{ readonly outcome: "ok" | "not_found" }>;
}

export interface RecipeStoreDeps {
  readonly persistence: RecipePersistence;
  readonly clock: Clock;
}

const NOT_FOUND: ReadOutcome = { outcome: "not_found" };

export const DRAFT_EXPIRY_SECONDS = 30 * 24 * 60 * 60;

export const UPLOAD_URL_SECONDS = 15 * 60;

const UPLOAD_LOCK_SECONDS = UPLOAD_URL_SECONDS + 5 * 60;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const EDITABLE_FIELDS = {
  title: (value: unknown) => typeof value === "string",
  intro: (value: unknown) => typeof value === "string",
  prepTime: Number.isFinite,
  cookTime: Number.isFinite,
  servings: Number.isFinite,
  tags: (value: unknown) => Array.isArray(value) && value.every((tag) => typeof tag === "string"),
  ingredients: Array.isArray,
  steps: (value: unknown) => Array.isArray(value) && value.every(isObject),
  coverImage: (value: unknown) => value === null || isObject(value),
  slug: (value: unknown) => typeof value === "string",
} satisfies Record<string, (value: unknown) => boolean>;

type EditableField = keyof typeof EDITABLE_FIELDS;

type InvalidField = Extract<PatchOutcome, { outcome: "invalid_field" }>;

const withoutProcessedAt = (image: unknown): unknown => {
  if (!isObject(image)) return image;
  const { processedAt: _processedAt, ...rest } = image;
  return rest;
};

const editsFrom = (
  body: Readonly<Record<string, unknown>>,
): { edits: Record<string, unknown> } | InvalidField => {
  const edits: Record<string, unknown> = {};
  for (const field of Object.keys(EDITABLE_FIELDS) as EditableField[]) {
    if (!(field in body)) continue;
    const value = body[field];
    if (!EDITABLE_FIELDS[field](value))
      return { outcome: "invalid_field", code: "invalid-field", field };
    edits[field] = value;
  }

  if ("coverImage" in edits) edits.coverImage = withoutProcessedAt(edits.coverImage);
  if (Array.isArray(edits.steps)) {
    const stepIds = new Set<string>();
    for (const step of edits.steps as Record<string, unknown>[]) {
      if (typeof step.stepId !== "string" || !isValidStepId(step.stepId))
        return { outcome: "invalid_field", code: "invalid-step-id", field: "steps" };
      if (stepIds.has(step.stepId))
        return { outcome: "invalid_field", code: "duplicate-step-id", field: "steps" };
      stepIds.add(step.stepId);
    }
    edits.steps = (edits.steps as Record<string, unknown>[]).map((step) =>
      "image" in step ? { ...step, image: withoutProcessedAt(step.image) } : step,
    );
  }
  return { edits };
};

const referencesProcessedImage = (recipe: Recipe): boolean =>
  recipe.coverImage?.processedAt !== undefined ||
  (recipe.steps ?? []).some((step) => step.image?.processedAt !== undefined);

const isUploading = (recipe: Recipe, nowSeconds: number): boolean =>
  recipe.uploadsLapseAt !== undefined && recipe.uploadsLapseAt > nowSeconds;

const droppedImages = (before: Recipe, edits: Readonly<Record<string, unknown>>): RecipeImage[] => {
  const { slug } = before;
  if (slug === undefined) return [];
  const dropped = "coverImage" in edits && edits.coverImage === null ? [coverImageOf(slug)] : [];
  if (!Array.isArray(edits.steps)) return dropped;
  const kept = new Set((edits.steps as RecipeStep[]).map((step) => step.stepId));
  for (const step of before.steps ?? []) {
    if (typeof step.stepId === "string" && !kept.has(step.stepId))
      dropped.push(stepImageOf(slug, step.stepId));
  }
  return dropped;
};

const isBlank = (value: unknown): boolean => typeof value !== "string" || value.trim().length === 0;

const publishErrors = (recipe: Recipe): PublishErrors => {
  const errors: PublishErrors = {};
  if (isBlank(recipe.title)) errors.title = "title is required";
  if (isBlank(recipe.intro)) errors.intro = "intro is required";

  if (isBlank(recipe.coverImage?.alt)) errors.coverImage = { alt: "coverImage.alt is required" };
  else if (recipe.coverImage?.processedAt === undefined)
    errors.coverImage = { processedAt: "Cover image still processing" };

  if (!Array.isArray(recipe.ingredients) || recipe.ingredients.length === 0)
    errors.ingredients = "At least one ingredient is required";

  const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
  if (steps.length === 0) {
    errors.steps = "At least one step is required";
    return errors;
  }
  if (steps.some((step) => isBlank(step.text)))
    errors.steps = "Every step must have non-empty text";

  const stepImages = steps
    .filter(
      (step) =>
        step.image && typeof step.stepId === "string" && step.image.processedAt === undefined,
    )
    .map((step) => ({
      order: typeof step.order === "number" ? step.order : 0,
      processedAt: "Step image still processing",
    }));
  if (stepImages.length > 0) errors.stepImages = stepImages;

  return errors;
};

export const createRecipeStore = ({ persistence, clock }: RecipeStoreDeps): RecipeStore => {
  const nowSeconds = (): number => clock().getTime() / 1000;
  const freshExpiry = (): number => Math.floor(nowSeconds()) + DRAFT_EXPIRY_SECONDS;
  const isLive = (recipe: Recipe): boolean =>
    typeof recipe.ttl !== "number" || recipe.ttl > nowSeconds();
  const live = (recipes: Recipe[]): Recipe[] => recipes.filter(isLive);
  const found = (recipe: Recipe | undefined): ReadOutcome =>
    recipe && isLive(recipe) ? { outcome: "ok", recipe } : NOT_FOUND;

  const claimSlug = async (slug: string): Promise<boolean> => {
    const holders = await persistence.findBySlug(slug);
    if (holders.some(isLive)) return false;
    for (const expired of holders) {
      if (
        !(await persistence.deleteRow(expired.id, {
          kind: "expired_draft",
          nowSeconds: nowSeconds(),
        }))
      )
        return false;
    }
    return true;
  };

  return {
    async getById(id) {
      return found(await persistence.getById(id));
    },

    async getPublishedBySlug(slug) {
      const holders = await persistence.findBySlug(slug);
      return found(holders.find((recipe) => recipe.status === "published" && isLive(recipe)));
    },

    async listPublished() {
      return live(await persistence.queryByStatus("published"));
    },

    async listForAdmin() {
      const [published, drafts] = await Promise.all([
        persistence.queryByStatus("published"),
        persistence.queryByStatus("draft"),
      ]);
      return live([...published, ...drafts]);
    },

    async listByAuthor(authorId) {
      return live(await persistence.queryByAuthor(authorId));
    },

    async tagCounts() {
      const counts = new Map<string, number>();
      for (const tags of await persistence.publishedTags()) {
        for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => a.tag.localeCompare(b.tag));
    },

    async create({ slug, author }) {
      const id = randomUUID();
      const claimed = slug ?? `draft-${id.slice(0, 8)}`;
      if (!(await claimSlug(claimed))) return { outcome: "slug_taken" };
      const now = clock().toISOString();
      const result = await persistence.commit(
        id,
        {
          set: {
            slug: claimed,
            status: "draft",
            ttl: freshExpiry(),
            title: "",
            intro: "",
            ingredients: [],
            steps: [],
            imageStatus: {},
            authorId: author.id,
            authorName: author.name,
            createdAt: now,
            updatedAt: now,
          },
        },
        { kind: "absent" },
      );
      if (!result.committed) throw new Error(`Recipe ${id} already exists`);
      return { outcome: "ok", recipe: result.recipe };
    },

    async patch(id, body) {
      const parsed = editsFrom(body);
      if ("outcome" in parsed) return parsed;
      const current = found(await persistence.getById(id));
      if (current.outcome === "not_found") return current;
      const { recipe } = current;

      const { slug, ...edits } = parsed.edits;
      const slugChange = typeof slug === "string" && slug !== recipe.slug ? slug : undefined;
      if (slugChange !== undefined) {
        if (!isValidSlug(slugChange))
          return { outcome: "invalid_field", code: "invalid-slug", field: "slug" };
        if (referencesProcessedImage(recipe) || isUploading(recipe, nowSeconds()))
          return { outcome: "slug_locked" };
        if (!(await claimSlug(slugChange))) return { outcome: "slug_taken" };
      }

      const set: RecipeRow = {
        ...edits,
        ...(slugChange !== undefined ? { slug: slugChange } : {}),
        updatedAt: clock().toISOString(),
        ...(recipe.status === "draft" ? { ttl: freshExpiry() } : {}),
      };
      const precondition: Precondition =
        slugChange !== undefined && recipe.slug !== undefined
          ? { kind: "slug_unlocked", nowSeconds: nowSeconds(), slug: recipe.slug }
          : { kind: "live", nowSeconds: nowSeconds() };
      const result = await persistence.commit(
        id,
        { set, forgetImages: droppedImages(recipe, edits) },
        precondition,
      );
      if (result.committed) {
        if (result.previous) await persistence.deleteImages(droppedImages(result.previous, edits));
        return { outcome: "ok", recipe: result.recipe };
      }
      if (precondition.kind === "live") return NOT_FOUND;
      return { outcome: result.reason === "slug_locked" ? "slug_locked" : "conflict" };
    },

    async publish(id) {
      const current = found(await persistence.getById(id));
      if (current.outcome === "not_found") return current;
      const errors = publishErrors(current.recipe);
      if (Object.keys(errors).length > 0) return { outcome: "invalid", errors };
      if (current.recipe.status === "published") return current;

      const result = await persistence.commit(
        id,
        { set: { status: "published", updatedAt: clock().toISOString() }, remove: ["ttl"] },
        { kind: "live", nowSeconds: nowSeconds() },
      );
      return result.committed ? { outcome: "ok", recipe: result.recipe } : NOT_FOUND;
    },

    async unpublish(id) {
      const current = found(await persistence.getById(id));
      if (current.outcome === "not_found" || current.recipe.status === "draft") return current;

      const result = await persistence.commit(
        id,
        { set: { status: "draft", ttl: freshExpiry(), updatedAt: clock().toISOString() } },
        { kind: "live", nowSeconds: nowSeconds() },
      );
      return result.committed ? { outcome: "ok", recipe: result.recipe } : NOT_FOUND;
    },

    async delete(id) {
      const current = found(await persistence.getById(id));
      if (current.outcome === "not_found") return current;
      if (!(await persistence.deleteRow(id, { kind: "live", nowSeconds: nowSeconds() })))
        return NOT_FOUND;
      return { outcome: "ok" };
    },

    async startImageUpload(id, slot) {
      const current = found(await persistence.getById(id));
      if (current.outcome === "not_found" || current.recipe.slug === undefined)
        return { outcome: "not_found" };
      const { slug, steps = [] } = current.recipe;
      if (slot.kind === "step" && !steps.some((step) => step.stepId === slot.stepId))
        return { outcome: "step_not_found" };

      const image = { slug, slot };
      const result = await persistence.commit(
        id,
        {
          set: {},
          startUpload: {
            image,
            lapsesAt: Math.floor(nowSeconds()) + UPLOAD_LOCK_SECONDS,
            nowSeconds: nowSeconds(),
          },
        },
        { kind: "at_slug", nowSeconds: nowSeconds(), slug },
      );
      if (!result.committed) return { outcome: "conflict" };
      return {
        outcome: "ok",
        uploadUrl: await persistence.presignUpload(image, UPLOAD_URL_SECONDS),
      };
    },

    async markImageProcessed(image) {
      const holder = (await persistence.findBySlug(image.slug)).find(isLive);
      if (!holder) return { outcome: "not_found" };
      const result = await persistence.commit(
        holder.id,
        { set: {}, markProcessed: { image, processedAt: clock().getTime() } },
        { kind: "at_slug", nowSeconds: nowSeconds(), slug: image.slug },
      );
      return { outcome: result.committed ? "ok" : "not_found" };
    },
  };
};
