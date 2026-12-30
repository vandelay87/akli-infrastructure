import { describe, expect, it } from "@jest/globals";

import {
  uploadKey,
  processedKey,
  variantKeys,
  processedPrefix,
  parseUploadKey,
  coverImageOf,
  stepImageOf,
  VARIANTS,
  isValidSlug,
  isValidStepId,
  RESERVED_SLUGS,
  type RecipeImage,
} from "./recipe-image";

const STEP_ID = "9d904a59-e83f-43b8-9f40-fbdb3008974c";
const cover = coverImageOf("beans-on-toast");
const step = stepImageOf("beans-on-toast", STEP_ID);

describe("recipe images", () => {
  it("names a cover image and a step image by slug and Slot", () => {
    expect(cover).toEqual({
      slug: "beans-on-toast",
      slot: { kind: "cover" },
    } satisfies RecipeImage);
    expect(step).toEqual({
      slug: "beans-on-toast",
      slot: { kind: "step", stepId: STEP_ID },
    } satisfies RecipeImage);
  });
});

describe("recipe image keys", () => {
  it("names a cover image upload, processed and variant keys", () => {
    expect(uploadKey(cover)).toBe("uploads/recipes/beans-on-toast/cover");
    expect(processedKey(cover)).toBe("recipes/beans-on-toast/cover");
    expect(variantKeys(cover)).toEqual({
      thumb: "recipes/beans-on-toast/cover-thumb.webp",
      medium: "recipes/beans-on-toast/cover-medium.webp",
      full: "recipes/beans-on-toast/cover-full.webp",
    });
  });

  it("names a step image upload, processed and variant keys", () => {
    expect(uploadKey(step)).toBe(`uploads/recipes/beans-on-toast/step-${STEP_ID}`);
    expect(processedKey(step)).toBe(`recipes/beans-on-toast/step-${STEP_ID}`);
    expect(variantKeys(step)).toEqual({
      thumb: `recipes/beans-on-toast/step-${STEP_ID}-thumb.webp`,
      medium: `recipes/beans-on-toast/step-${STEP_ID}-medium.webp`,
      full: `recipes/beans-on-toast/step-${STEP_ID}-full.webp`,
    });
  });

  it("matches every URL personal-website's recipeImageUrl builds: recipes/<slug>/<slot>-<variant>.webp", () => {
    const personalWebsitePath = (slug: string, imageType: string, variant: string) =>
      `recipes/${slug}/${imageType}-${variant}.webp`;

    for (const variant of VARIANTS) {
      expect(variantKeys(cover)[variant]).toBe(
        personalWebsitePath("beans-on-toast", "cover", variant),
      );
      expect(variantKeys(step)[variant]).toBe(
        personalWebsitePath("beans-on-toast", `step-${STEP_ID}`, variant),
      );
    }
  });

  it("names the prefix that holds every processed image of a recipe", () => {
    expect(processedPrefix("beans-on-toast")).toBe("recipes/beans-on-toast/");
  });
});

describe("isValidSlug", () => {
  it("accepts simple lowercase ASCII slugs", () => {
    expect(isValidSlug("beans-on-toast")).toBe(true);
    expect(isValidSlug("a")).toBe(true);
    expect(isValidSlug("recipe-1")).toBe(true);
    expect(isValidSlug("123")).toBe(true);
  });

  it("rejects uppercase letters", () => {
    expect(isValidSlug("BEANS")).toBe(false);
    expect(isValidSlug("Beans-On-Toast")).toBe(false);
  });

  it("rejects whitespace", () => {
    expect(isValidSlug("  beans  ")).toBe(false);
    expect(isValidSlug("beans on toast")).toBe(false);
  });

  it("rejects leading or trailing hyphens", () => {
    expect(isValidSlug("-beans")).toBe(false);
    expect(isValidSlug("beans-")).toBe(false);
    expect(isValidSlug("-beans-")).toBe(false);
  });

  it("rejects non-ASCII characters and punctuation", () => {
    expect(isValidSlug("beans!")).toBe(false);
    expect(isValidSlug("beans/toast")).toBe(false);
    expect(isValidSlug("café")).toBe(false);
    expect(isValidSlug("beans_on_toast")).toBe(false);
  });

  it("rejects empty string and slugs longer than 100 characters", () => {
    expect(isValidSlug("")).toBe(false);
    expect(isValidSlug("a".repeat(100))).toBe(true);
    expect(isValidSlug("a".repeat(101))).toBe(false);
  });

  it("rejects reserved slugs", () => {
    expect(RESERVED_SLUGS).toEqual(expect.arrayContaining(["new", "admin", "drafts", "images"]));
    for (const reserved of ["new", "admin", "drafts", "images"]) {
      expect(isValidSlug(reserved)).toBe(false);
    }
  });
});

describe("isValidStepId", () => {
  it("accepts a UUID", () => {
    expect(isValidStepId(STEP_ID)).toBe(true);
  });

  it("rejects anything that is not a UUID", () => {
    expect(isValidStepId("2")).toBe(false);
    expect(isValidStepId(`${STEP_ID}/extra`)).toBe(false);
    expect(isValidStepId("")).toBe(false);
  });
});

describe("parseUploadKey", () => {
  it("reads back the cover and step images their upload keys were built from", () => {
    expect(parseUploadKey("uploads/recipes/beans-on-toast/cover")).toEqual(cover);
    expect(parseUploadKey(`uploads/recipes/beans-on-toast/step-${STEP_ID}`)).toEqual(step);
    expect(parseUploadKey(uploadKey(cover))).toEqual(cover);
    expect(parseUploadKey(uploadKey(step))).toEqual(step);
  });

  it.each([
    ["a different prefix", "uploads/not-recipes/beans-on-toast/cover"],
    ["the processed prefix", "recipes/beans-on-toast/cover"],
    ["no slot", "uploads/recipes/beans-on-toast"],
    ["an empty slot", "uploads/recipes/beans-on-toast/"],
    ["an extra segment", "uploads/recipes/beans-on-toast/cover/extra"],
    ["an empty slug", "uploads/recipes//cover"],
    ["an invalid slug", "uploads/recipes/Beans/cover"],
    ["a reserved slug", "uploads/recipes/admin/cover"],
    ["an unknown slot", "uploads/recipes/beans-on-toast/junk"],
    ["a step with no ID", "uploads/recipes/beans-on-toast/step-"],
    ["a step with an invalid ID", "uploads/recipes/beans-on-toast/step-2"],
  ])("rejects a key with %s", (_, key) => {
    expect(parseUploadKey(key)).toBeUndefined();
  });
});
