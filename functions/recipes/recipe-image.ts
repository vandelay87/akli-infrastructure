export const VARIANTS = ["thumb", "medium", "full"] as const;

export type Variant = (typeof VARIANTS)[number];

export type Slot = { readonly kind: "cover" } | { readonly kind: "step"; readonly stepId: string };

export interface RecipeImage {
  readonly slug: string;
  readonly slot: Slot;
}

export const coverImageOf = (slug: string): RecipeImage => ({ slug, slot: { kind: "cover" } });

export const stepImageOf = (slug: string, stepId: string): RecipeImage => ({
  slug,
  slot: { kind: "step", stepId },
});

export const UPLOAD_PREFIX = "uploads/recipes/";
export const PROCESSED_PREFIX = "recipes/";
const STEP_SLOT_PREFIX = "step-";

const slotName = (slot: Slot): string =>
  slot.kind === "cover" ? "cover" : `${STEP_SLOT_PREFIX}${slot.stepId}`;

export const uploadPrefix = (slug: string): string => `${UPLOAD_PREFIX}${slug}/`;

export const uploadKey = (image: RecipeImage): string =>
  `${uploadPrefix(image.slug)}${slotName(image.slot)}`;

export const processedPrefix = (slug: string): string => `${PROCESSED_PREFIX}${slug}/`;

export const processedKey = (image: RecipeImage): string =>
  `${processedPrefix(image.slug)}${slotName(image.slot)}`;

export const variantKeys = (image: RecipeImage): Record<Variant, string> => {
  const base = processedKey(image);
  const keyOf = (variant: Variant) => `${base}-${variant}.webp`;
  return { thumb: keyOf("thumb"), medium: keyOf("medium"), full: keyOf("full") };
};

export const RESERVED_SLUGS: readonly string[] = ["new", "admin", "drafts", "images"];

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export const isValidSlug = (slug: string): boolean => {
  if (slug.length < 1 || slug.length > 100) return false;
  if (!SLUG_REGEX.test(slug)) return false;
  if (RESERVED_SLUGS.includes(slug)) return false;
  return true;
};

const STEP_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isValidStepId = (stepId: string): boolean => {
  return STEP_ID_REGEX.test(stepId);
};

const parseSlot = (name: string): Slot | undefined => {
  if (name === "cover") return { kind: "cover" };
  if (!name.startsWith(STEP_SLOT_PREFIX)) return undefined;
  const stepId = name.slice(STEP_SLOT_PREFIX.length);
  return isValidStepId(stepId) ? { kind: "step", stepId } : undefined;
};

export const parseUploadKey = (key: string): RecipeImage | undefined => {
  if (!key.startsWith(UPLOAD_PREFIX)) return undefined;
  const segments = key.slice(UPLOAD_PREFIX.length).split("/");
  if (segments.length !== 2) return undefined;
  const [slug, slotSegment] = segments;
  if (!isValidSlug(slug)) return undefined;
  const slot = parseSlot(slotSegment);
  return slot ? { slug, slot } : undefined;
};
