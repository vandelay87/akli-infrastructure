import { coverImageOf, processedKey, stepImageOf, type RecipeImage } from "./recipe-image";

export type RecipeStatus = "draft" | "published";

export type RecipeRow = Readonly<Record<string, unknown>>;

export interface RecipeImageRef {
  readonly processedAt?: number;
  readonly [attribute: string]: unknown;
}

export interface RecipeStep {
  readonly stepId?: string;
  readonly image?: RecipeImageRef;
  readonly [attribute: string]: unknown;
}

export interface Recipe {
  readonly id: string;
  readonly slug?: string;
  readonly status?: RecipeStatus;
  readonly authorId?: string;
  readonly ttl?: number;
  readonly tags: readonly string[];
  readonly coverImage?: RecipeImageRef;
  readonly steps?: readonly RecipeStep[];
  readonly uploadsLapseAt?: number;
  readonly [attribute: string]: unknown;
}

export type Precondition =
  | { readonly kind: "absent" }
  | { readonly kind: "live"; readonly nowSeconds: number }
  | { readonly kind: "expired_draft"; readonly nowSeconds: number }
  | { readonly kind: "at_slug"; readonly nowSeconds: number; readonly slug: string }
  | { readonly kind: "slug_unlocked"; readonly nowSeconds: number; readonly slug: string };

export interface RecipeChange {
  readonly set: RecipeRow;
  readonly remove?: readonly string[];
  readonly forgetImages?: readonly RecipeImage[];
  readonly startUpload?: {
    readonly image: RecipeImage;
    readonly lapsesAt: number;
    readonly nowSeconds: number;
  };
  readonly markProcessed?: { readonly image: RecipeImage; readonly processedAt: number };
}

export type CommitFailure = "slug_locked" | "precondition_failed";

export type CommitResult =
  | { readonly committed: true; readonly recipe: Recipe; readonly previous?: Recipe }
  | { readonly committed: false; readonly reason: CommitFailure };

export interface RecipePersistence {
  getById(id: string): Promise<Recipe | undefined>;
  findBySlug(slug: string): Promise<Recipe[]>;
  queryByStatus(status: RecipeStatus): Promise<Recipe[]>;
  queryByAuthor(authorId: string): Promise<Recipe[]>;
  publishedTags(): Promise<string[][]>;
  commit(id: string, change: RecipeChange, precondition: Precondition): Promise<CommitResult>;
  deleteRow(id: string, precondition: Precondition): Promise<boolean>;
  deleteImages(images: readonly RecipeImage[]): Promise<void>;
  presignUpload(image: RecipeImage, expiresInSeconds: number): Promise<string>;
}

const isLiveRow = (row: RecipeRow | undefined, nowSeconds: number): boolean =>
  row !== undefined && (typeof row.ttl !== "number" || row.ttl > nowSeconds);

const numberMapOf = (value: unknown): Record<string, number> =>
  (value as Record<string, number> | undefined) ?? {};

const isSlugLocked = (row: RecipeRow | undefined, nowSeconds: number): boolean =>
  Object.keys(numberMapOf(row?.imageStatus)).length > 0 ||
  Object.values(numberMapOf(row?.uploadsInProgress)).some((lapsesAt) => lapsesAt > nowSeconds);

const isAtSlug = (row: RecipeRow | undefined, nowSeconds: number, slug: string): boolean =>
  isLiveRow(row, nowSeconds) && row?.slug === slug;

export const holds = (precondition: Precondition, row: RecipeRow | undefined): boolean => {
  switch (precondition.kind) {
    case "absent":
      return row === undefined;
    case "live":
      return isLiveRow(row, precondition.nowSeconds);
    case "expired_draft":
      return (
        row?.status === "draft" && typeof row.ttl === "number" && row.ttl <= precondition.nowSeconds
      );
    case "at_slug":
      return isAtSlug(row, precondition.nowSeconds, precondition.slug);
    case "slug_unlocked":
      return (
        isAtSlug(row, precondition.nowSeconds, precondition.slug) &&
        !isSlugLocked(row, precondition.nowSeconds)
      );
  }
};

export const applyChange = (
  id: string,
  row: RecipeRow | undefined,
  change: RecipeChange,
): RecipeRow => {
  const { set, remove = [], forgetImages = [], startUpload, markProcessed } = change;
  const next: Record<string, unknown> = { ...row, ...set, id };
  for (const attribute of remove) delete next[attribute];
  if (forgetImages.length > 0 && next.imageStatus) {
    const imageStatus = { ...numberMapOf(next.imageStatus) };
    for (const image of forgetImages) delete imageStatus[processedKey(image)];
    next.imageStatus = imageStatus;
  }
  if (startUpload) {
    const unlapsed = Object.entries(numberMapOf(next.uploadsInProgress)).filter(
      ([, lapsesAt]) => lapsesAt > startUpload.nowSeconds,
    );
    next.uploadsInProgress = {
      ...Object.fromEntries(unlapsed),
      [processedKey(startUpload.image)]: startUpload.lapsesAt,
    };
  }
  if (markProcessed) {
    const key = processedKey(markProcessed.image);
    const { [key]: _released, ...uploadsInProgress } = numberMapOf(next.uploadsInProgress);
    next.imageStatus = { ...numberMapOf(next.imageStatus), [key]: markProcessed.processedAt };
    next.uploadsInProgress = uploadsInProgress;
  }
  return next;
};

export const commitFailure = (
  precondition: Precondition,
  row: RecipeRow | undefined,
): CommitFailure => {
  return precondition.kind === "slug_unlocked" && isSlugLocked(row, precondition.nowSeconds)
    ? "slug_locked"
    : "precondition_failed";
};

export const tagsOf = (tags: unknown): string[] => {
  if (tags instanceof Set) return Array.from(tags) as string[];
  if (Array.isArray(tags)) return tags as string[];
  if (tags && typeof tags === "object" && "wrapperName" in tags && "values" in tags) {
    return (tags as { values: string[] }).values;
  }
  return [];
};

export const recipeFromRow = (row: RecipeRow): Recipe => {
  const { imageStatus, uploadsInProgress, ...rest } = row;
  const processed = numberMapOf(imageStatus);
  const lapseTimes = Object.values(numberMapOf(uploadsInProgress));
  const slug = typeof row.slug === "string" ? row.slug : undefined;
  const coverImage = row.coverImage as RecipeImageRef | undefined;

  const coverProcessedAt = slug ? processed[processedKey(coverImageOf(slug))] : undefined;

  const steps = Array.isArray(row.steps)
    ? (row.steps as RecipeStep[]).map((step) => {
        if (!slug || typeof step.stepId !== "string" || !step.image) return step;
        const processedAt = processed[processedKey(stepImageOf(slug, step.stepId))];
        return processedAt !== undefined
          ? { ...step, image: { ...step.image, processedAt } }
          : step;
      })
    : row.steps;

  return {
    ...rest,
    id: row.id as string,
    tags: tagsOf(row.tags),
    coverImage:
      coverImage && coverProcessedAt !== undefined
        ? { ...coverImage, processedAt: coverProcessedAt }
        : coverImage,
    steps,
    ...(lapseTimes.length > 0 ? { uploadsLapseAt: Math.max(...lapseTimes) } : {}),
  } as Recipe;
};
