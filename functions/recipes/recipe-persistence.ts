import { isObject, unreachable } from "../guards";
import { coverImageOf, processedKey, stepImageOf, type RecipeImage } from "./recipe-image";

export type RecipeStatus = "draft" | "published";

export type RecipeRow = Readonly<Record<string, unknown>>;

export interface RecipeImageRef {
  readonly processedAt?: number;
  readonly [attribute: string]: unknown;
}

export interface RecipeStep {
  readonly stepId?: string;
  readonly image?: RecipeImageRef | null;
  readonly [attribute: string]: unknown;
}

export interface Recipe {
  readonly id: string;
  readonly slug?: string;
  readonly status?: RecipeStatus;
  readonly authorId?: string;
  readonly ttl?: number;
  readonly tags: readonly string[];
  readonly coverImage?: RecipeImageRef | null;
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
  getById: (id: string) => Promise<Recipe | undefined>;
  findBySlug: (slug: string) => Promise<Recipe[]>;
  queryByStatus: (status: RecipeStatus) => Promise<Recipe[]>;
  queryByAuthor: (authorId: string) => Promise<Recipe[]>;
  publishedTags: () => Promise<string[][]>;
  commit: (id: string, change: RecipeChange, precondition: Precondition) => Promise<CommitResult>;
  deleteRow: (id: string, precondition: Precondition) => Promise<boolean>;
  deleteImages: (images: readonly RecipeImage[]) => Promise<void>;
  presignUpload: (image: RecipeImage, expiresInSeconds: number) => Promise<string>;
}

const isLiveRow = (row: RecipeRow | undefined, nowSeconds: number): boolean =>
  row !== undefined && (typeof row.ttl !== "number" || row.ttl > nowSeconds);

export const numberMapOf = (value: unknown): Record<string, number> =>
  isObject(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number",
        ),
      )
    : {};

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
    default:
      return unreachable(precondition);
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

const stringsIn = (values: readonly unknown[]): string[] =>
  values.filter((value) => typeof value === "string");

export const tagsOf = (tags: unknown): string[] => {
  if (tags instanceof Set) return stringsIn(Array.from(tags));
  if (Array.isArray(tags)) return stringsIn(tags);
  if (isObject(tags) && "wrapperName" in tags && Array.isArray(tags.values)) {
    return stringsIn(tags.values);
  }
  return [];
};

const imageRefOf = (value: unknown): RecipeImageRef | null | undefined => {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const { processedAt, ...rest } = value;
  return typeof processedAt === "number" ? { ...rest, processedAt } : rest;
};

const withProcessedAt = (
  image: RecipeImageRef | null | undefined,
  processedAt: number | undefined,
): RecipeImageRef | null | undefined =>
  image && processedAt !== undefined ? { ...image, processedAt } : image;

export const rowId = (row: RecipeRow): string => {
  if (typeof row.id !== "string") throw new Error("A recipe row has no id");
  return row.id;
};

export const recipeFromRow = (row: RecipeRow): Recipe => {
  const {
    id: _id,
    slug,
    status,
    authorId,
    ttl,
    tags,
    coverImage,
    steps,
    imageStatus,
    uploadsInProgress,
    ...rest
  } = row;
  const processed = numberMapOf(imageStatus);
  const lapseTimes = Object.values(numberMapOf(uploadsInProgress));
  const knownSlug = typeof slug === "string" ? slug : undefined;
  const processedAtOf = (imageAt: (slug: string) => RecipeImage): number | undefined =>
    knownSlug === undefined ? undefined : processed[processedKey(imageAt(knownSlug))];

  const stepOf = ({ stepId, image, ...step }: Record<string, unknown>): RecipeStep => {
    const processedAt =
      typeof stepId === "string"
        ? processedAtOf((recipeSlug) => stepImageOf(recipeSlug, stepId))
        : undefined;
    return {
      ...step,
      ...(typeof stepId === "string" ? { stepId } : {}),
      ...(image === undefined ? {} : { image: withProcessedAt(imageRefOf(image), processedAt) }),
    };
  };

  return {
    ...rest,
    id: rowId(row),
    ...(knownSlug === undefined ? {} : { slug: knownSlug }),
    ...(status === "draft" || status === "published" ? { status } : {}),
    ...(typeof authorId === "string" ? { authorId } : {}),
    ...(typeof ttl === "number" ? { ttl } : {}),
    tags: tagsOf(tags),
    coverImage: withProcessedAt(imageRefOf(coverImage), processedAtOf(coverImageOf)),
    steps: Array.isArray(steps) ? steps.filter(isObject).map(stepOf) : undefined,
    ...(lapseTimes.length > 0 ? { uploadsLapseAt: Math.max(...lapseTimes) } : {}),
  };
};
