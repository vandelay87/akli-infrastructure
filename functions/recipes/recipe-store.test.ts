import { describe, expect, it } from "@jest/globals";

import { coverImageOf, stepImageOf } from "./recipe-image";
import type { RecipeRow } from "./recipe-persistence";
import { createInMemoryRecipePersistence } from "./recipe-persistence-memory";
import { createRecipeStore } from "./recipe-store";

const NOW = new Date("2026-12-19T12:00:00Z");
const NOW_SECONDS = NOW.getTime() / 1000;

const row = (overrides: Record<string, unknown> = {}): RecipeRow => {
  return {
    id: "recipe-1",
    slug: "lamb-ragu",
    title: "Lamb Ragu",
    status: "published",
    authorId: "author-1",
    tags: ["Italian"],
    createdAt: "2026-04-08T12:00:00Z",
    ...overrides,
  };
};

const draft = (overrides: Record<string, unknown> = {}) =>
  row({ status: "draft", ttl: NOW_SECONDS + 60, ...overrides });

const expiredDraft = (overrides: Record<string, unknown> = {}) =>
  row({ status: "draft", ttl: NOW_SECONDS - 1, ...overrides });

const setup = (...rows: RecipeRow[]) => {
  const persistence = createInMemoryRecipePersistence(rows);
  return { persistence, store: createRecipeStore({ persistence, clock: () => NOW }) };
};

const storeWith = (...rows: RecipeRow[]) => setup(...rows).store;

describe("Recipe store reads", () => {
  describe("get by id", () => {
    it("returns a live Draft", async () => {
      const store = storeWith(draft());

      const result = await store.getById("recipe-1");

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ id: "recipe-1", status: "draft" }),
      });
    });

    it("returns not_found for a missing recipe", async () => {
      expect(await storeWith().getById("missing")).toEqual({ outcome: "not_found" });
    });

    it("returns not_found for an expired Draft", async () => {
      expect(await storeWith(expiredDraft()).getById("recipe-1")).toEqual({ outcome: "not_found" });
    });

    it("treats a Draft whose expiry is exactly now as expired", async () => {
      expect(await storeWith(draft({ ttl: NOW_SECONDS })).getById("recipe-1")).toEqual({
        outcome: "not_found",
      });
    });
  });

  describe("get a Published Recipe by slug", () => {
    it("returns the Published Recipe holding the slug", async () => {
      const result = await storeWith(row()).getPublishedBySlug("lamb-ragu");

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ id: "recipe-1" }),
      });
    });

    it("returns not_found when only a Draft holds the slug", async () => {
      expect(await storeWith(draft()).getPublishedBySlug("lamb-ragu")).toEqual({
        outcome: "not_found",
      });
    });

    it("finds the Published Recipe when an expired Draft also holds the slug", async () => {
      const store = storeWith(expiredDraft({ id: "old-draft" }), row({ id: "published" }));

      const result = await store.getPublishedBySlug("lamb-ragu");

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ id: "published" }),
      });
    });

    it("returns not_found for an unknown slug", async () => {
      expect(await storeWith(row()).getPublishedBySlug("other")).toEqual({ outcome: "not_found" });
    });
  });

  describe("lists", () => {
    it("lists Published Recipes newest first", async () => {
      const store = storeWith(
        row({ id: "older", createdAt: "2026-01-01T00:00:00Z" }),
        row({ id: "newer", createdAt: "2026-02-01T00:00:00Z" }),
        draft({ id: "a-draft" }),
      );

      const recipes = await store.listPublished();

      expect(recipes.map((r) => r.id)).toEqual(["newer", "older"]);
    });

    it("admin list holds Published Recipes then live Drafts, leaving out expired Drafts", async () => {
      const store = storeWith(
        row({ id: "published" }),
        draft({ id: "live-draft" }),
        expiredDraft({ id: "expired-draft" }),
      );

      const recipes = await store.listForAdmin();

      expect(recipes.map((r) => r.id)).toEqual(["published", "live-draft"]);
    });

    it("lists an author's recipes, leaving out their expired Drafts and other authors' recipes", async () => {
      const store = storeWith(
        row({ id: "mine" }),
        draft({ id: "my-draft" }),
        expiredDraft({ id: "my-expired-draft" }),
        row({ id: "theirs", authorId: "author-2" }),
      );

      const recipes = await store.listByAuthor("author-1");

      expect(recipes.map((r) => r.id).sort()).toEqual(["mine", "my-draft"]);
    });
  });

  describe("tag counts", () => {
    it("counts the tags of Published Recipes only, sorted by tag", async () => {
      const store = storeWith(
        row({ id: "1", tags: ["Italian", "Slow Cook"] }),
        row({ id: "2", tags: ["Italian"] }),
        draft({ id: "3", tags: ["Vegan"] }),
      );

      expect(await store.tagCounts()).toEqual([
        { tag: "Italian", count: 2 },
        { tag: "Slow Cook", count: 1 },
      ]);
    });
  });

  describe("processed images", () => {
    it("composes each processed image's processedAt and leaves imageStatus out", async () => {
      const stepId = "a0000000-0000-4000-8000-000000000001";
      const store = storeWith(
        row({
          coverImage: { alt: "cover" },
          steps: [{ stepId, image: { alt: "step" } }],
          imageStatus: { "recipes/lamb-ragu/cover": 100, [`recipes/lamb-ragu/step-${stepId}`]: 0 },
        }),
      );

      const result = await store.getById("recipe-1");

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          coverImage: { alt: "cover", processedAt: 100 },
          steps: [{ stepId, image: { alt: "step", processedAt: 0 } }],
        }),
      });
      expect(result.outcome === "ok" && result.recipe).not.toHaveProperty("imageStatus");
    });
  });
});

const DRAFT_EXPIRY_SECONDS = 30 * 24 * 60 * 60;
const author = { id: "author-1", name: "Akli" };

describe("Recipe store lifecycle", () => {
  describe("create", () => {
    it("makes a Draft that expires 30 days from now, readable by id", async () => {
      const store = storeWith();

      const created = await store.create({ slug: "beans-on-toast", author });

      expect(created).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          slug: "beans-on-toast",
          status: "draft",
          ttl: NOW_SECONDS + DRAFT_EXPIRY_SECONDS,
          authorId: "author-1",
        }),
      });
      const id = created.outcome === "ok" ? created.recipe.id : "";
      expect(await store.getById(id)).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "beans-on-toast" }),
      });
    });

    it("generates a draft-<id> slug when none is requested", async () => {
      const created = await storeWith().create({ author });

      expect(created.outcome === "ok" && created.recipe.slug).toBe(
        created.outcome === "ok" && `draft-${created.recipe.id.slice(0, 8)}`,
      );
    });

    it.each([
      ["a Published Recipe", row()],
      ["a live Draft", draft()],
    ])("refuses a slug held by %s with slug_taken", async (_, holder) => {
      const store = storeWith(holder);

      expect(await store.create({ slug: "lamb-ragu", author })).toEqual({ outcome: "slug_taken" });
      expect(await store.listForAdmin()).toHaveLength(1);
    });

    it("claims a slug held only by an expired Draft, deleting that Draft", async () => {
      const { store, persistence } = setup(expiredDraft({ id: "old-draft" }));

      const created = await store.create({ slug: "lamb-ragu", author });

      expect(created).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "lamb-ragu" }),
      });
      expect(await persistence.getById("old-draft")).toBeUndefined();
    });

    it("returns slug_taken when the expired Draft was refreshed before it could be deleted", async () => {
      const persistence = createInMemoryRecipePersistence([draft({ id: "refreshed" })]);
      const staleLookup = {
        ...persistence,
        findBySlug: () =>
          Promise.resolve([
            { id: "refreshed", tags: [], status: "draft" as const, ttl: NOW_SECONDS - 1 },
          ]),
      };
      const store = createRecipeStore({ persistence: staleLookup, clock: () => NOW });

      expect(await store.create({ slug: "lamb-ragu", author })).toEqual({ outcome: "slug_taken" });
      expect(await persistence.getById("refreshed")).toBeDefined();
    });
  });

  describe("publish", () => {
    const stepA = "a0000000-0000-4000-8000-000000000001";
    const stepB = "a0000000-0000-4000-8000-000000000002";
    const coverKey = "recipes/lamb-ragu/cover";
    const stepKey = (stepId: string) => `recipes/lamb-ragu/step-${stepId}`;

    const publishable = (overrides: Record<string, unknown> = {}) =>
      draft({
        intro: "A rich ragu.",
        coverImage: { alt: "A bowl of ragu" },
        ingredients: [{ item: "lamb" }],
        steps: [{ stepId: stepA, order: 1, text: "Sear." }],
        imageStatus: { [coverKey]: 100 },
        updatedAt: "2026-04-08T12:00:00Z",
        ...overrides,
      });

    it("makes a ready Draft a Published Recipe with no expiry", async () => {
      const { store, persistence } = setup(publishable());

      const result = await store.publish("recipe-1");

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ status: "published", updatedAt: NOW.toISOString() }),
      });
      expect(result.outcome === "ok" && result.recipe).not.toHaveProperty("ttl");
      expect(await persistence.getById("recipe-1")).not.toHaveProperty("ttl");
    });

    it("is idempotent: publishing a Published Recipe returns it unchanged", async () => {
      const store = storeWith(publishable({ status: "published", ttl: undefined }));

      const result = await store.publish("recipe-1");

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ status: "published", updatedAt: "2026-04-08T12:00:00Z" }),
      });
    });

    it("returns invalid with an error for each missing required field", async () => {
      const store = storeWith(
        publishable({ title: "", intro: "  ", coverImage: {}, ingredients: [], steps: [] }),
      );

      expect(await store.publish("recipe-1")).toEqual({
        outcome: "invalid",
        errors: {
          title: "title is required",
          intro: "intro is required",
          coverImage: { alt: "coverImage.alt is required" },
          ingredients: "At least one ingredient is required",
          steps: "At least one step is required",
        },
      });
    });

    it("returns invalid when a step has empty text", async () => {
      const store = storeWith(publishable({ steps: [{ stepId: stepA, order: 1, text: "   " }] }));

      expect(await store.publish("recipe-1")).toEqual({
        outcome: "invalid",
        errors: { steps: "Every step must have non-empty text" },
      });
    });

    it("returns invalid while the cover image or a step image is still processing", async () => {
      const store = storeWith(
        publishable({
          steps: [
            { stepId: stepA, order: 1, text: "Sear.", image: { alt: "seared" } },
            { stepId: stepB, order: 2, text: "Simmer.", image: { alt: "simmering" } },
          ],
          imageStatus: { [stepKey(stepA)]: 100 },
        }),
      );

      expect(await store.publish("recipe-1")).toEqual({
        outcome: "invalid",
        errors: {
          coverImage: { processedAt: "Cover image still processing" },
          stepImages: [{ order: 2, processedAt: "Step image still processing" }],
        },
      });
    });

    it("applies the checks to a Published Recipe too", async () => {
      const store = storeWith(publishable({ status: "published", ttl: undefined, title: "" }));

      expect(await store.publish("recipe-1")).toEqual({
        outcome: "invalid",
        errors: { title: "title is required" },
      });
    });

    it("returns not_found for a missing recipe or an expired Draft", async () => {
      const store = storeWith(publishable({ ttl: NOW_SECONDS - 1 }));

      expect(await store.publish("recipe-1")).toEqual({ outcome: "not_found" });
      expect(await store.publish("missing")).toEqual({ outcome: "not_found" });
    });
  });

  describe("unpublish", () => {
    it("turns a Published Recipe back into a Draft that expires 30 days from now", async () => {
      const store = storeWith(row());

      expect(await store.unpublish("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          status: "draft",
          ttl: NOW_SECONDS + DRAFT_EXPIRY_SECONDS,
          updatedAt: NOW.toISOString(),
        }),
      });
    });

    it("is idempotent: unpublishing a Draft returns it unchanged", async () => {
      const store = storeWith(draft());

      expect(await store.unpublish("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ status: "draft", ttl: NOW_SECONDS + 60 }),
      });
    });

    it("returns not_found for a missing recipe or an expired Draft", async () => {
      const store = storeWith(expiredDraft());

      expect(await store.unpublish("recipe-1")).toEqual({ outcome: "not_found" });
      expect(await store.unpublish("missing")).toEqual({ outcome: "not_found" });
    });
  });

  describe("delete", () => {
    it("removes the row only, leaving its images to the stream cleanup", async () => {
      const { store, persistence } = setup(row());

      expect(await store.delete("recipe-1")).toEqual({ outcome: "ok" });

      expect(await persistence.getById("recipe-1")).toBeUndefined();
      expect(persistence.deletedImages).toEqual([]);
    });

    it("returns not_found for a missing recipe or an expired Draft, removing nothing", async () => {
      const { store, persistence } = setup(expiredDraft());

      expect(await store.delete("recipe-1")).toEqual({ outcome: "not_found" });
      expect(await store.delete("missing")).toEqual({ outcome: "not_found" });
      expect(await persistence.getById("recipe-1")).toBeDefined();
    });
  });
});

describe("Recipe store edits", () => {
  const stepA = "a0000000-0000-4000-8000-00000000000a";
  const stepB = "a0000000-0000-4000-8000-00000000000b";

  describe("editable fields", () => {
    it("saves every editable field and stamps updatedAt", async () => {
      const store = storeWith(draft());
      const edit = {
        title: "Lamb Shoulder Ragu",
        intro: "Slow and rich.",
        prepTime: 20,
        cookTime: 240,
        servings: 4,
        tags: ["Italian", "Slow Cook"],
        ingredients: [{ item: "lamb shoulder", quantity: "1", unit: "kg" }],
        steps: [{ stepId: stepA, order: 1, text: "Sear." }],
        coverImage: { alt: "A bowl of ragu" },
      };

      const result = await store.patch("recipe-1", edit);

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ ...edit, updatedAt: NOW.toISOString() }),
      });
      expect(await store.getById("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining(edit),
      });
    });

    it("ignores fields that are not editable, including the status the editor sends", async () => {
      const store = storeWith(draft({ coverImage: { alt: "cover" }, imageStatus: {} }));

      const result = await store.patch("recipe-1", {
        title: "Renamed",
        status: "published",
        imageStatus: { "recipes/lamb-ragu/cover": 1 },
        authorId: "someone-else",
        ttl: 1,
        createdAt: "2000-01-01T00:00:00Z",
        id: "other-id",
      });

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          id: "recipe-1",
          title: "Renamed",
          status: "draft",
          authorId: "author-1",
          createdAt: "2026-04-08T12:00:00Z",
          coverImage: { alt: "cover" },
        }),
      });
      expect(await store.getById("other-id")).toEqual({ outcome: "not_found" });
    });

    it.each<[string, unknown]>([
      ["title", 42],
      ["intro", ["not", "text"]],
      ["prepTime", "20"],
      ["cookTime", {}],
      ["servings", "4"],
      ["tags", "Italian"],
      ["tags", ["Italian", 7]],
      ["ingredients", "lamb"],
      ["steps", { stepId: stepA }],
      ["steps", ["Sear."]],
      ["coverImage", "cover.jpg"],
      ["coverImage", ["cover"]],
      ["slug", 12],
    ])("returns invalid-field for a wrong-typed %s, saving nothing", async (field, value) => {
      const store = storeWith(draft());

      expect(await store.patch("recipe-1", { title: "Renamed", [field]: value })).toEqual({
        outcome: "invalid_field",
        code: "invalid-field",
        field,
      });
      expect(await store.getById("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ title: "Lamb Ragu" }),
      });
    });

    it("accepts null to remove a cover image", async () => {
      const store = storeWith(draft({ coverImage: { alt: "cover" } }));

      expect(await store.patch("recipe-1", { coverImage: null })).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ coverImage: null }),
      });
    });

    it("strips a client-supplied processedAt from the cover and step images", async () => {
      const store = storeWith(draft());

      const result = await store.patch("recipe-1", {
        coverImage: { alt: "cover", processedAt: 1 },
        steps: [{ stepId: stepA, text: "Sear.", image: { alt: "seared", processedAt: 1 } }],
      });

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          coverImage: { alt: "cover" },
          steps: [{ stepId: stepA, text: "Sear.", image: { alt: "seared" } }],
        }),
      });
    });

    it.each<[string, unknown[], string]>([
      ["a step with no stepId", [{ text: "Sear." }], "invalid-step-id"],
      ["a stepId that is not a UUID", [{ stepId: "step-1", text: "Sear." }], "invalid-step-id"],
      ["two steps sharing a stepId", [{ stepId: stepA }, { stepId: stepA }], "duplicate-step-id"],
    ])("refuses %s", async (_, steps, code) => {
      expect(await storeWith(draft()).patch("recipe-1", { steps })).toEqual({
        outcome: "invalid_field",
        code,
        field: "steps",
      });
    });
  });

  describe("changing the slug", () => {
    const coverKey = "recipes/lamb-ragu/cover";

    it("moves the recipe to a free slug", async () => {
      const store = storeWith(row({ imageStatus: {} }));

      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "lamb-shoulder-ragu" }),
      });
      expect(await store.getPublishedBySlug("lamb-shoulder-ragu")).toEqual(
        expect.objectContaining({ outcome: "ok" }),
      );
      expect(await store.getPublishedBySlug("lamb-ragu")).toEqual({ outcome: "not_found" });
    });

    it("returns invalid-slug for a slug that breaks the slug rules", async () => {
      expect(await storeWith(row()).patch("recipe-1", { slug: "Not A Slug" })).toEqual({
        outcome: "invalid_field",
        code: "invalid-slug",
        field: "slug",
      });
    });

    it("accepts the current slug while the Slug Lock holds", async () => {
      const store = storeWith(
        row({ coverImage: { alt: "cover" }, imageStatus: { [coverKey]: 100 } }),
      );

      expect(await store.patch("recipe-1", { slug: "lamb-ragu", title: "Renamed" })).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "lamb-ragu", title: "Renamed" }),
      });
    });

    it("returns slug_taken for a slug a live recipe holds, saving nothing", async () => {
      const store = storeWith(row(), draft({ id: "recipe-2", slug: "beans-on-toast" }));

      expect(await store.patch("recipe-1", { slug: "beans-on-toast", title: "Renamed" })).toEqual({
        outcome: "slug_taken",
      });
      expect(await store.getById("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "lamb-ragu", title: "Lamb Ragu" }),
      });
    });

    it("claims a slug held only by an expired Draft", async () => {
      const { store, persistence } = setup(
        row({ imageStatus: {} }),
        expiredDraft({ id: "old-draft", slug: "beans-on-toast" }),
      );

      expect(await store.patch("recipe-1", { slug: "beans-on-toast" })).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "beans-on-toast" }),
      });
      expect(await persistence.getById("old-draft")).toBeUndefined();
    });

    it("returns slug_locked while a Recipe Image is processed, saving nothing", async () => {
      const store = storeWith(
        row({ coverImage: { alt: "cover" }, imageStatus: { [coverKey]: 100 } }),
      );

      expect(
        await store.patch("recipe-1", { slug: "lamb-shoulder-ragu", title: "Renamed" }),
      ).toEqual({ outcome: "slug_locked" });
      expect(await store.getById("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "lamb-ragu", title: "Lamb Ragu" }),
      });
    });

    it("returns slug_locked when the commit finds a processed image the recipe does not reference", async () => {
      const store = storeWith(row({ imageStatus: { [coverKey]: 100 } }));

      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
        outcome: "slug_locked",
      });
    });

    describe("when the recipe changes between the read and the commit", () => {
      const racing = (before: RecipeRow, atCommit: RecipeRow) => {
        const persistence = createInMemoryRecipePersistence([atCommit]);
        const stale = createInMemoryRecipePersistence([before]);
        return createRecipeStore({
          persistence: { ...persistence, getById: (id: string) => stale.getById(id) },
          clock: () => NOW,
        });
      };

      it("returns slug_locked when an image was processed in between", async () => {
        const store = racing(
          row({ imageStatus: {} }),
          row({ coverImage: { alt: "cover" }, imageStatus: { [coverKey]: 100 } }),
        );

        expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
          outcome: "slug_locked",
        });
      });

      it("returns conflict when the slug changed in between", async () => {
        const store = racing(row({ imageStatus: {} }), row({ slug: "lamb-stew", imageStatus: {} }));

        expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
          outcome: "conflict",
        });
      });
    });
  });

  describe("dropping images", () => {
    const coverKey = "recipes/lamb-ragu/cover";
    const stepKey = (stepId: string) => `recipes/lamb-ragu/step-${stepId}`;
    const withImages = (overrides: Record<string, unknown> = {}) =>
      row({
        coverImage: { alt: "cover" },
        steps: [
          { stepId: stepA, text: "Sear.", image: { alt: "seared" } },
          { stepId: stepB, text: "Simmer.", image: { alt: "simmering" } },
        ],
        imageStatus: { [coverKey]: 100, [stepKey(stepA)]: 200, [stepKey(stepB)]: 300 },
        ...overrides,
      });

    it("removing the cover forgets it and deletes its variants", async () => {
      const { store, persistence } = setup(
        withImages({ steps: [], imageStatus: { [coverKey]: 100 } }),
      );

      expect(await store.patch("recipe-1", { coverImage: null })).toEqual(
        expect.objectContaining({ outcome: "ok" }),
      );

      expect(persistence.deletedImages).toEqual([coverImageOf("lamb-ragu")]);
      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({ outcome: "ok" }),
      );
    });

    it("removing a step forgets only that step's image and deletes its variants", async () => {
      const { store, persistence } = setup(withImages());

      const result = await store.patch("recipe-1", {
        steps: [{ stepId: stepA, text: "Sear.", image: { alt: "seared" } }],
      });

      expect(result).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          coverImage: { alt: "cover", processedAt: 100 },
          steps: [{ stepId: stepA, text: "Sear.", image: { alt: "seared", processedAt: 200 } }],
        }),
      });
      expect(persistence.deletedImages).toEqual([stepImageOf("lamb-ragu", stepB)]);

      await store.patch("recipe-1", {
        steps: [{ stepId: stepA }, { stepId: stepB, text: "Simmer.", image: { alt: "simmering" } }],
      });
      const readded = await store.getById("recipe-1");
      expect(readded.outcome === "ok" && readded.recipe.steps?.[1].image).toEqual({
        alt: "simmering",
      });
    });

    it("reordering steps drops nothing", async () => {
      const { store, persistence } = setup(withImages());

      await store.patch("recipe-1", { steps: [{ stepId: stepB }, { stepId: stepA }] });

      expect(persistence.deletedImages).toEqual([]);
    });

    it("an edit that leaves the images alone drops nothing", async () => {
      const { store, persistence } = setup(withImages());

      await store.patch("recipe-1", { title: "Renamed", coverImage: { alt: "new alt" } });

      expect(persistence.deletedImages).toEqual([]);
    });

    it("works out which images were dropped from the recipe as it was at the commit", async () => {
      const persistence = createInMemoryRecipePersistence([withImages()]);
      const stale = createInMemoryRecipePersistence([
        withImages({ steps: [{ stepId: stepA, text: "Sear." }] }),
      ]);
      const store = createRecipeStore({
        persistence: { ...persistence, getById: (id: string) => stale.getById(id) },
        clock: () => NOW,
      });

      await store.patch("recipe-1", { steps: [{ stepId: stepA, text: "Sear." }] });

      expect(persistence.deletedImages).toEqual([stepImageOf("lamb-ragu", stepB)]);
    });
  });

  describe("Draft Expiry", () => {
    it("refreshes a Draft's expiry", async () => {
      expect(await storeWith(draft()).patch("recipe-1", { title: "Renamed" })).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ ttl: NOW_SECONDS + DRAFT_EXPIRY_SECONDS }),
      });
    });

    it("sets no expiry on a Published Recipe", async () => {
      const result = await storeWith(row()).patch("recipe-1", { title: "Renamed" });

      expect(result.outcome === "ok" && result.recipe).not.toHaveProperty("ttl");
    });

    it("returns not_found for a missing recipe or an expired Draft, saving nothing", async () => {
      const store = storeWith(expiredDraft());

      expect(await store.patch("recipe-1", { title: "Renamed" })).toEqual({ outcome: "not_found" });
      expect(await store.patch("missing", { title: "Renamed" })).toEqual({ outcome: "not_found" });
    });
  });
});

describe("Recipe store image uploads", () => {
  const stepId = "a0000000-0000-4000-8000-000000000001";
  const cover = { kind: "cover" } as const;

  const clocked = (...rows: RecipeRow[]) => {
    const persistence = createInMemoryRecipePersistence(rows);
    const clock = { now: NOW };
    return {
      persistence,
      clock,
      store: createRecipeStore({ persistence, clock: () => clock.now }),
    };
  };

  const secondsAfter = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

  describe("starting an upload", () => {
    it("returns an upload URL for the slot, valid for 15 minutes", async () => {
      const { store } = clocked(draft({ steps: [{ stepId }] }));

      expect(await store.startImageUpload("recipe-1", cover)).toEqual({
        outcome: "ok",
        uploadUrl: `memory://uploads/recipes/lamb-ragu/cover?expiresIn=${15 * 60}`,
      });
      expect(await store.startImageUpload("recipe-1", { kind: "step", stepId })).toEqual({
        outcome: "ok",
        uploadUrl: `memory://uploads/recipes/lamb-ragu/step-${stepId}?expiresIn=${15 * 60}`,
      });
    });

    it("holds the Slug Lock for 5 minutes past the URL expiry, so an upload started at the last moment can still be processed", async () => {
      const { store, clock } = clocked(row({ imageStatus: {} }));
      await store.startImageUpload("recipe-1", cover);

      clock.now = secondsAfter(20 * 60 - 1);
      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
        outcome: "slug_locked",
      });

      clock.now = secondsAfter(20 * 60);
      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({ slug: "lamb-shoulder-ragu" }),
      });
    });

    it("returns step_not_found for a step the recipe does not have", async () => {
      const { store } = clocked(draft({ steps: [{ stepId }] }));

      expect(
        await store.startImageUpload("recipe-1", {
          kind: "step",
          stepId: "b0000000-0000-4000-8000-000000000002",
        }),
      ).toEqual({
        outcome: "step_not_found",
      });
    });

    it.each([
      ["a missing recipe", []],
      ["an expired Draft", [expiredDraft()]],
      ["a recipe with no slug", [draft({ slug: undefined })]],
    ])("returns not_found for %s", async (_, rows) => {
      expect(await clocked(...rows).store.startImageUpload("recipe-1", cover)).toEqual({
        outcome: "not_found",
      });
    });

    it("returns conflict when the slug changed between the read and the commit", async () => {
      const persistence = createInMemoryRecipePersistence([draft({ slug: "lamb-stew" })]);
      const stale = createInMemoryRecipePersistence([draft()]);
      const store = createRecipeStore({
        persistence: { ...persistence, getById: (id: string) => stale.getById(id) },
        clock: () => NOW,
      });

      expect(await store.startImageUpload("recipe-1", cover)).toEqual({ outcome: "conflict" });
    });
  });

  describe("marking an image processed", () => {
    it("stamps the image and releases the upload, leaving the processed image to hold the Slug Lock", async () => {
      const { store } = clocked(draft({ coverImage: { alt: "cover" }, imageStatus: {} }));
      await store.startImageUpload("recipe-1", cover);

      expect(await store.markImageProcessed(coverImageOf("lamb-ragu"))).toEqual({ outcome: "ok" });

      expect(await store.getById("recipe-1")).toEqual({
        outcome: "ok",
        recipe: expect.objectContaining({
          coverImage: { alt: "cover", processedAt: NOW.getTime() },
        }),
      });
      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual({
        outcome: "slug_locked",
      });
    });

    it("clears the in-progress entry, so a dropped image no longer holds the Slug Lock", async () => {
      const { store } = clocked(draft({ coverImage: { alt: "cover" }, imageStatus: {} }));
      await store.startImageUpload("recipe-1", cover);
      await store.markImageProcessed(coverImageOf("lamb-ragu"));
      await store.patch("recipe-1", { coverImage: null });

      expect(await store.patch("recipe-1", { slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({ outcome: "ok" }),
      );
    });

    it("stamps a row created before imageStatus existed", async () => {
      const { store } = clocked(draft({ steps: [{ stepId, image: { alt: "step" } }] }));

      expect(await store.markImageProcessed(stepImageOf("lamb-ragu", stepId))).toEqual({
        outcome: "ok",
      });
      const result = await store.getById("recipe-1");
      expect(result.outcome === "ok" && result.recipe.steps?.[0].image).toEqual({
        alt: "step",
        processedAt: NOW.getTime(),
      });
    });

    it.each([
      ["no recipe holds the slug", []],
      ["only an expired Draft holds the slug", [expiredDraft()]],
    ])("returns not_found when %s", async (_, rows) => {
      expect(await clocked(...rows).store.markImageProcessed(coverImageOf("lamb-ragu"))).toEqual({
        outcome: "not_found",
      });
    });
  });
});
