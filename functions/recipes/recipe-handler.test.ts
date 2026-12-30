import { describe, expect, it } from "@jest/globals";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import { apiEvent, type ApiEventClaims, jsonBody } from "../api-event";
import { isObject } from "../guards";
import { createRecipeHandler } from "./recipe-handler";
import type { RecipePersistence, RecipeRow } from "./recipe-persistence";
import { createInMemoryRecipePersistence } from "./recipe-persistence-memory";
import { createRecipeStore } from "./recipe-store";

const CONTRIBUTOR: ApiEventClaims = {
  sub: "contributor-user-id",
  email: "contributor@example.com",
  name: "Test Contributor",
  groups: ["contributor"],
};
const ADMIN: ApiEventClaims = {
  sub: "admin-user-id",
  email: "admin@example.com",
  name: "Admin User",
  groups: ["admin"],
};

const response = (result: APIGatewayProxyStructuredResultV2) => ({
  statusCode: result.statusCode,
  body: jsonBody(result),
  raw: result.body ?? "",
});

/** The value at `path` inside a parsed body, or undefined when the path isn't there. */
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((current, key) => {
    if (Array.isArray(current) && typeof key === "number") return current[key];
    return isObject(current) && typeof key === "string" ? current[key] : undefined;
  }, value);

const textAt = (value: unknown, ...path: (string | number)[]): string => {
  const text = at(value, ...path);
  if (typeof text !== "string") throw new Error(`No string at ${path.join(".")}`);
  return text;
};

const RECIPE_NOT_FOUND = { error: "recipe-not-found", message: expect.any(String) };
const FORBIDDEN = { error: "forbidden", message: expect.any(String) };
const INVALID_REQUEST = { error: "invalid-request", message: expect.any(String) };

// Sample published recipe item as it would appear in DynamoDB
const publishedRecipeItem = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  return {
    id: "recipe-uuid-1",
    slug: "slow-cooked-lamb-ragu",
    title: "Slow-Cooked Lamb Ragu",
    intro: "A rich, hearty ragu.",
    coverImage: { alt: "A bowl of lamb ragu" },
    ingredients: [{ item: "lamb shoulder", quantity: "1", unit: "kg" }],
    steps: [
      {
        stepId: "a0000000-0000-4000-8000-000000000001",
        order: 1,
        text: "Season the lamb and sear.",
      },
    ],
    tags: new Set(["Italian", "Slow Cook"]),
    prepTime: 20,
    cookTime: 240,
    servings: 4,
    status: "published",
    authorId: "contributor-user-id",
    authorName: "Test Contributor",
    createdAt: "2026-04-08T12:00:00Z",
    updatedAt: "2026-04-08T14:30:00Z",
    ...overrides,
  };
};

const draftRecipeItem = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  return publishedRecipeItem({
    status: "draft",
    slug: "my-draft-recipe",
    title: "My Draft Recipe",
    ...overrides,
  });
};

describe("PATCH /recipes/{id}", () => {
  const NOW = new Date("2026-12-19T12:00:00Z");
  const NOW_SECONDS = NOW.getTime() / 1000;
  const stepA = "a0000000-0000-4000-8000-00000000000a";
  const stepB = "a0000000-0000-4000-8000-00000000000b";
  const slug = "slow-cooked-lamb-ragu";
  const coverKey = `recipes/${slug}/cover`;
  const stepKey = (stepId: string) => `recipes/${slug}/step-${stepId}`;

  const recipeWithImages = (overrides: Record<string, unknown> = {}) =>
    publishedRecipeItem({
      coverImage: { alt: "A bowl of lamb ragu" },
      steps: [
        { stepId: stepA, order: 1, text: "Sear.", image: { alt: "seared lamb" } },
        { stepId: stepB, order: 2, text: "Simmer.", image: { alt: "simmering" } },
      ],
      imageStatus: { [coverKey]: 100, [stepKey(stepA)]: 200, [stepKey(stepB)]: 300 },
      ...overrides,
    });
  const plainRecipe = (overrides: Record<string, unknown> = {}) =>
    publishedRecipeItem({ imageStatus: {}, ...overrides });
  const liveDraft = (overrides: Record<string, unknown> = {}) =>
    draftRecipeItem({ ttl: NOW_SECONDS + 60, imageStatus: {}, ...overrides });

  const setupWith = (persistence: RecipePersistence) => {
    const routes = createRecipeHandler(createRecipeStore({ persistence, clock: () => NOW }));
    return async (
      body: unknown,
      { claims = ADMIN, id = "recipe-uuid-1" }: { claims?: ApiEventClaims; id?: string } = {},
    ) => {
      return response(
        await routes(
          apiEvent({ routeKey: "PATCH /recipes/{id}", claims, pathParameters: { id }, body }),
        ),
      );
    };
  };

  const setup = (...rows: RecipeRow[]) => {
    const persistence = createInMemoryRecipePersistence(rows);
    return { persistence, patch: setupWith(persistence) };
  };

  const stored = async (persistence: RecipePersistence) => persistence.getById("recipe-uuid-1");

  describe("auth", () => {
    it("returns 403 forbidden when a contributor edits another author's recipe, saving nothing", async () => {
      const { persistence, patch } = setup(plainRecipe({ authorId: "other-contributor-id" }));

      expect(await patch({ title: "Changed" }, { claims: CONTRIBUTOR })).toEqual(
        expect.objectContaining({ statusCode: 403, body: FORBIDDEN }),
      );
      expect((await stored(persistence))?.title).toBe("Slow-Cooked Lamb Ragu");
    });

    it.each([
      ["the author", CONTRIBUTOR],
      ["an admin", ADMIN],
    ])("lets %s edit the recipe", async (_, claims) => {
      const { persistence, patch } = setup(plainRecipe());

      expect((await patch({ title: "Changed" }, { claims })).statusCode).toBe(200);
      expect((await stored(persistence))?.title).toBe("Changed");
    });
  });

  it("returns 404 recipe-not-found for a missing recipe and for an expired Draft", async () => {
    const { patch } = setup(draftRecipeItem({ ttl: NOW_SECONDS - 60 }));

    expect(await patch({ title: "Changed" })).toEqual(
      expect.objectContaining({ statusCode: 404, body: RECIPE_NOT_FOUND }),
    );
    expect(await patch({ title: "Changed" }, { id: "missing" })).toEqual(
      expect.objectContaining({ statusCode: 404, body: RECIPE_NOT_FOUND }),
    );
  });

  it("returns 400 invalid-request for a malformed body, saving nothing", async () => {
    const { persistence, patch } = setup(plainRecipe());

    expect(await patch('{"title":')).toEqual(
      expect.objectContaining({ statusCode: 400, body: INVALID_REQUEST }),
    );
    expect((await stored(persistence))?.title).toBe("Slow-Cooked Lamb Ragu");
  });

  it("saves the editor's real payload, ignoring the status it sends", async () => {
    const { persistence, patch } = setup(liveDraft({ steps: [] }));
    const payload = {
      title: "Lamb Ragu",
      intro: "Rich.",
      prepTime: 20,
      cookTime: 240,
      servings: 4,
      tags: ["Italian"],
      ingredients: [{ item: "lamb", quantity: "1", unit: "kg" }],
      steps: [{ stepId: stepA, order: 1, text: "Sear." }],
      coverImage: { alt: "A bowl of ragu" },
      status: "published",
      slug: "my-draft-recipe",
    };

    const { statusCode, body } = await patch(payload);

    expect(statusCode).toBe(200);
    const { status: _status, ...saved } = payload;
    expect(body).toEqual(
      expect.objectContaining({ ...saved, status: "draft", updatedAt: NOW.toISOString() }),
    );
    expect(await stored(persistence)).toEqual(
      expect.objectContaining({ ...saved, status: "draft" }),
    );
  });

  it("returns the recipe with processedAt composed and without imageStatus or uploads in progress", async () => {
    const { body, raw } = await setup(
      recipeWithImages({ uploadsInProgress: { [coverKey]: NOW_SECONDS + 60 } }),
    ).patch({ title: "Changed" });

    expect(at(body, "coverImage")).toEqual({ alt: "A bowl of lamb ragu", processedAt: 100 });
    expect(at(body, "steps", 0, "image")).toEqual({ alt: "seared lamb", processedAt: 200 });
    expect(raw).not.toContain("imageStatus");
    expect(raw).not.toMatch(/upload/i);
  });

  it("leaves imageStatus and other fields that are not editable unchanged", async () => {
    const { persistence, patch } = setup(plainRecipe({ coverImage: { alt: "cover" } }));

    const { statusCode } = await patch({
      imageStatus: { [coverKey]: 1 },
      authorId: "someone-else",
      createdAt: "2000-01-01T00:00:00Z",
    });

    expect(statusCode).toBe(200);
    expect(await stored(persistence)).toEqual(
      expect.objectContaining({
        coverImage: { alt: "cover" },
        authorId: "contributor-user-id",
        createdAt: "2026-04-08T12:00:00Z",
      }),
    );
  });

  it("returns 400 invalid-field for a wrong-typed editable field, saving nothing", async () => {
    const { persistence, patch } = setup(plainRecipe());

    expect(await patch({ title: "Changed", servings: "four" })).toEqual(
      expect.objectContaining({
        statusCode: 400,
        body: { error: "invalid-field", message: expect.any(String), field: "servings" },
      }),
    );
    expect((await stored(persistence))?.title).toBe("Slow-Cooked Lamb Ragu");
  });

  it.each<[string, unknown, string, string]>([
    ["a step with no stepId", { steps: [{ text: "Sear." }] }, "invalid-step-id", "steps"],
    ["a stepId that is not a UUID", { steps: [{ stepId: "step-1" }] }, "invalid-step-id", "steps"],
    [
      "two steps sharing a stepId",
      { steps: [{ stepId: stepA }, { stepId: stepA }] },
      "duplicate-step-id",
      "steps",
    ],
    ["an invalid slug", { slug: "Not A Slug" }, "invalid-slug", "slug"],
  ])("returns 400 for %s", async (_, body, error, field) => {
    expect(await setup(plainRecipe()).patch(body)).toEqual(
      expect.objectContaining({
        statusCode: 400,
        body: { error, message: expect.any(String), field },
      }),
    );
  });

  describe("slug changes", () => {
    it("moves a recipe with no images to a free slug", async () => {
      const { persistence, patch } = setup(plainRecipe());

      expect(await patch({ slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({
          statusCode: 200,
          body: expect.objectContaining({ slug: "lamb-shoulder-ragu" }),
        }),
      );
      expect((await stored(persistence))?.slug).toBe("lamb-shoulder-ragu");
    });

    it("returns 409 slug-taken for a slug another recipe holds", async () => {
      const { patch } = setup(
        plainRecipe(),
        liveDraft({ id: "recipe-uuid-2", slug: "lamb-shoulder-ragu" }),
      );

      expect(await patch({ slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({
          statusCode: 409,
          body: { error: "slug-taken", message: 'Slug "lamb-shoulder-ragu" is already in use.' },
        }),
      );
    });

    const SLUG_LOCKED = {
      error: "slug-locked",
      message: "Cannot change slug after images have been uploaded. Delete uploaded images first.",
    };

    it("returns 409 slug-locked for a recipe with a processed image", async () => {
      const { persistence, patch } = setup(recipeWithImages());

      expect(await patch({ slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({ statusCode: 409, body: SLUG_LOCKED }),
      );
      expect((await stored(persistence))?.slug).toBe(slug);
    });

    it("returns 409 slug-locked when the precondition fails at commit", async () => {
      const persistence = createInMemoryRecipePersistence([recipeWithImages()]);
      const stale = createInMemoryRecipePersistence([plainRecipe()]);
      const patch = setupWith({ ...persistence, getById: (id: string) => stale.getById(id) });

      expect(await patch({ slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({ statusCode: 409, body: SLUG_LOCKED }),
      );
      expect((await stored(persistence))?.slug).toBe(slug);
    });

    it("returns 409 conflict when the slug changed underneath", async () => {
      const persistence = createInMemoryRecipePersistence([plainRecipe({ slug: "lamb-stew" })]);
      const stale = createInMemoryRecipePersistence([plainRecipe()]);
      const patch = setupWith({ ...persistence, getById: (id: string) => stale.getById(id) });

      expect(await patch({ slug: "lamb-shoulder-ragu" })).toEqual(
        expect.objectContaining({
          statusCode: 409,
          body: {
            error: "conflict",
            message: "Recipe was modified by another request. Please retry.",
          },
        }),
      );
    });
  });
});

describe("Recipe read routes", () => {
  const NOW = new Date("2026-12-19T12:00:00Z");
  const NOW_SECONDS = NOW.getTime() / 1000;
  const stepId1 = "a0000000-0000-4000-8000-000000000001";
  const stepId2 = "a0000000-0000-4000-8000-000000000002";

  const liveDraft = (overrides: Record<string, unknown> = {}) =>
    draftRecipeItem({ ttl: NOW_SECONDS + 60, ...overrides });
  const expiredDraft = (overrides: Record<string, unknown> = {}) =>
    draftRecipeItem({ ttl: NOW_SECONDS - 60, ...overrides });

  const handlerWith = (...rows: RecipeRow[]) => {
    return createRecipeHandler(
      createRecipeStore({ persistence: createInMemoryRecipePersistence(rows), clock: () => NOW }),
    );
  };

  const get = async (
    routeHandler: ReturnType<typeof handlerWith>,
    routeKey: string,
    {
      claims,
      pathParameters,
    }: { claims?: ApiEventClaims; pathParameters?: Record<string, string> } = {},
  ) => {
    return response(await routeHandler(apiEvent({ routeKey, claims, pathParameters })));
  };

  describe("GET /recipes", () => {
    it("returns the lightweight fields of Published Recipes only, with tags as an array", async () => {
      const routes = handlerWith(publishedRecipeItem(), liveDraft({ id: "draft-1" }));

      const { statusCode, body } = await get(routes, "GET /recipes");

      expect(statusCode).toBe(200);
      expect(body).toEqual([
        {
          id: "recipe-uuid-1",
          title: "Slow-Cooked Lamb Ragu",
          slug: "slow-cooked-lamb-ragu",
          coverImage: { alt: "A bowl of lamb ragu" },
          tags: ["Italian", "Slow Cook"],
          prepTime: 20,
          cookTime: 240,
          servings: 4,
          createdAt: "2026-04-08T12:00:00Z",
        },
      ]);
    });
  });

  describe("GET /recipes/{slug}", () => {
    it("returns the full Published Recipe, with processedAt composed and imageStatus left out", async () => {
      const routes = handlerWith(
        publishedRecipeItem({
          steps: [
            { stepId: stepId1, order: 1, text: "Sear.", image: { alt: "seared" } },
            { stepId: stepId2, order: 2, text: "Simmer.", image: { alt: "simmering" } },
          ],
          imageStatus: {
            "recipes/slow-cooked-lamb-ragu/cover": 0,
            [`recipes/slow-cooked-lamb-ragu/step-${stepId1}`]: 1_745_000_000_002,
            "recipes/recipe-uuid-1/cover": 9,
          },
          uploadsInProgress: { [`recipes/slow-cooked-lamb-ragu/step-${stepId2}`]: 4_000_000_000 },
        }),
      );

      const { statusCode, body } = await get(routes, "GET /recipes/{slug}", {
        pathParameters: { slug: "slow-cooked-lamb-ragu" },
      });

      expect(statusCode).toBe(200);
      expect(body).toEqual({
        id: "recipe-uuid-1",
        slug: "slow-cooked-lamb-ragu",
        title: "Slow-Cooked Lamb Ragu",
        intro: "A rich, hearty ragu.",
        coverImage: { alt: "A bowl of lamb ragu", processedAt: 0 },
        ingredients: [{ item: "lamb shoulder", quantity: "1", unit: "kg" }],
        steps: [
          {
            stepId: stepId1,
            order: 1,
            text: "Sear.",
            image: { alt: "seared", processedAt: 1_745_000_000_002 },
          },
          { stepId: stepId2, order: 2, text: "Simmer.", image: { alt: "simmering" } },
        ],
        tags: ["Italian", "Slow Cook"],
        prepTime: 20,
        cookTime: 240,
        servings: 4,
        status: "published",
        authorId: "contributor-user-id",
        authorName: "Test Contributor",
        createdAt: "2026-04-08T12:00:00Z",
        updatedAt: "2026-04-08T14:30:00Z",
      });
    });

    it("returns 404 for a slug only a Draft holds, without leaking it", async () => {
      const routes = handlerWith(liveDraft());

      const { statusCode, body } = await get(routes, "GET /recipes/{slug}", {
        pathParameters: { slug: "my-draft-recipe" },
      });

      expect(statusCode).toBe(404);
      expect(body).toEqual(RECIPE_NOT_FOUND);
    });

    it("returns 400 missing-fields when no slug comes with the request", async () => {
      expect(await get(handlerWith(), "GET /recipes/{slug}")).toEqual(
        expect.objectContaining({
          statusCode: 400,
          body: { error: "missing-fields", message: "slug is required.", fields: ["slug"] },
        }),
      );
    });

    it("returns 404 for an unknown slug", async () => {
      const { statusCode } = await get(handlerWith(), "GET /recipes/{slug}", {
        pathParameters: { slug: "nothing-here" },
      });

      expect(statusCode).toBe(404);
    });
  });

  describe("GET /me/recipes", () => {
    it("returns the caller's live recipes, full and newest first", async () => {
      const routes = handlerWith(
        publishedRecipeItem({
          id: "older",
          createdAt: "2026-01-01T00:00:00Z",
          uploadsInProgress: { "recipes/slow-cooked-lamb-ragu/cover": 4_000_000_000 },
        }),
        liveDraft({ id: "newer", createdAt: "2026-02-01T00:00:00Z" }),
        expiredDraft({ id: "expired", createdAt: "2026-03-01T00:00:00Z" }),
        publishedRecipeItem({ id: "someone-else", authorId: "other-user-id" }),
      );

      const { statusCode, body } = await get(routes, "GET /me/recipes", { claims: CONTRIBUTOR });

      expect(statusCode).toBe(200);
      expect(body).toEqual([
        expect.objectContaining({ id: "newer" }),
        expect.objectContaining({ id: "older" }),
      ]);
      expect(at(body, 1)).toEqual(
        expect.objectContaining({ intro: "A rich, hearty ragu.", tags: ["Italian", "Slow Cook"] }),
      );
      expect(at(body, 1)).not.toHaveProperty("imageStatus");
      expect(at(body, 1)).not.toHaveProperty("uploadsLapseAt");
      expect(at(body, 1)).not.toHaveProperty("uploadsInProgress");
    });
  });

  describe("GET /recipes/admin", () => {
    it("returns 403 forbidden for a non-admin", async () => {
      expect(await get(handlerWith(), "GET /recipes/admin", { claims: CONTRIBUTOR })).toEqual(
        expect.objectContaining({ statusCode: 403, body: FORBIDDEN }),
      );
    });

    it("lists Published Recipes then live Drafts in the admin projection, leaving out expired Drafts", async () => {
      const routes = handlerWith(
        publishedRecipeItem(),
        liveDraft({ id: "draft-1" }),
        expiredDraft({ id: "expired" }),
      );

      const { statusCode, body } = await get(routes, "GET /recipes/admin", { claims: ADMIN });

      expect(statusCode).toBe(200);
      expect(body).toEqual([expect.anything(), expect.objectContaining({ id: "draft-1" })]);
      expect(at(body, 0)).toEqual({
        id: "recipe-uuid-1",
        title: "Slow-Cooked Lamb Ragu",
        slug: "slow-cooked-lamb-ragu",
        coverImage: { alt: "A bowl of lamb ragu" },
        tags: ["Italian", "Slow Cook"],
        prepTime: 20,
        cookTime: 240,
        servings: 4,
        createdAt: "2026-04-08T12:00:00Z",
        status: "published",
        updatedAt: "2026-04-08T14:30:00Z",
      });
    });
  });

  describe("GET /recipes/admin/{id}", () => {
    const byId = (id: string, claims: ApiEventClaims = ADMIN) => ({
      claims,
      pathParameters: { id },
    });

    it("returns 403 forbidden for a non-admin", async () => {
      const routes = handlerWith(publishedRecipeItem());

      expect(
        await get(routes, "GET /recipes/admin/{id}", byId("recipe-uuid-1", CONTRIBUTOR)),
      ).toEqual(expect.objectContaining({ statusCode: 403, body: FORBIDDEN }));
    });

    it("returns a live Draft in full to an admin", async () => {
      const routes = handlerWith(liveDraft({ id: "draft-1", imageStatus: {} }));

      const { statusCode, body } = await get(routes, "GET /recipes/admin/{id}", byId("draft-1"));

      expect(statusCode).toBe(200);
      expect(body).toEqual(
        expect.objectContaining({
          id: "draft-1",
          status: "draft",
          ttl: NOW_SECONDS + 60,
          tags: ["Italian", "Slow Cook"],
        }),
      );
      expect(body).not.toHaveProperty("imageStatus");
    });

    it("returns 404 recipe-not-found for a missing recipe and for an expired Draft", async () => {
      const routes = handlerWith(expiredDraft({ id: "expired" }));

      expect(await get(routes, "GET /recipes/admin/{id}", byId("missing"))).toEqual(
        expect.objectContaining({ statusCode: 404, body: RECIPE_NOT_FOUND }),
      );
      expect(await get(routes, "GET /recipes/admin/{id}", byId("expired"))).toEqual(
        expect.objectContaining({ statusCode: 404, body: RECIPE_NOT_FOUND }),
      );
    });
  });

  describe("GET /recipes/tags", () => {
    it("counts the tags of Published Recipes, sorted by tag, ignoring Drafts", async () => {
      const routes = handlerWith(
        publishedRecipeItem({ id: "1", tags: new Set(["Italian", "Slow Cook"]) }),
        publishedRecipeItem({ id: "2", tags: ["Italian"] }),
        liveDraft({ id: "3", tags: ["Vegan"] }),
      );

      const { statusCode, body } = await get(routes, "GET /recipes/tags");

      expect(statusCode).toBe(200);
      expect(body).toEqual([
        { tag: "Italian", count: 2 },
        { tag: "Slow Cook", count: 1 },
      ]);
    });

    it("returns an empty list when nothing is published", async () => {
      expect((await get(handlerWith(liveDraft()), "GET /recipes/tags")).body).toEqual([]);
    });
  });
});

describe("Recipe lifecycle routes", () => {
  const NOW = new Date("2026-12-19T12:00:00Z");
  const NOW_SECONDS = NOW.getTime() / 1000;
  const FRESH_EXPIRY = NOW_SECONDS + 30 * 24 * 60 * 60;
  const stepId = "a0000000-0000-4000-8000-000000000001";
  const coverKey = "recipes/my-draft-recipe/cover";
  const stepKey = `recipes/my-draft-recipe/step-${stepId}`;

  const readyDraft = (overrides: Record<string, unknown> = {}) =>
    draftRecipeItem({
      ttl: NOW_SECONDS + 60,
      steps: [{ stepId, order: 1, text: "Sear.", image: { alt: "seared" } }],
      imageStatus: { [coverKey]: 100, [stepKey]: 200 },
      ...overrides,
    });
  const expiredDraft = () => draftRecipeItem({ ttl: NOW_SECONDS - 60 });

  const setup = (...rows: RecipeRow[]) => {
    const persistence = createInMemoryRecipePersistence(rows);
    const routes = createRecipeHandler(createRecipeStore({ persistence, clock: () => NOW }));
    const call = async (
      routeKey: string,
      { claims = ADMIN, id, body }: { claims?: ApiEventClaims; id?: string; body?: unknown } = {},
    ) => {
      return response(
        await routes(apiEvent({ routeKey, claims, pathParameters: id ? { id } : undefined, body })),
      );
    };
    return { persistence, call };
  };

  describe.each([
    ["POST /recipes/drafts", undefined],
    ["PATCH /recipes/{id}/publish", "recipe-uuid-1"],
    ["PATCH /recipes/{id}/unpublish", "recipe-uuid-1"],
  ])("%s auth", (routeKey, id) => {
    it("returns 403 forbidden for a contributor, even the author", async () => {
      expect(await setup(readyDraft()).call(routeKey, { id, claims: CONTRIBUTOR })).toEqual(
        expect.objectContaining({ statusCode: 403, body: FORBIDDEN }),
      );
    });
  });

  describe("POST /recipes/drafts", () => {
    it("creates a Draft with the requested slug, expiring in 30 days, credited to the caller", async () => {
      const { persistence, call } = setup();

      const { statusCode, body } = await call("POST /recipes/drafts", {
        body: { slug: "beans-on-toast" },
      });

      expect(statusCode).toBe(201);
      expect(body).toEqual({ id: expect.any(String), slug: "beans-on-toast" });
      expect(await persistence.getById(textAt(body, "id"))).toEqual(
        expect.objectContaining({
          status: "draft",
          ttl: FRESH_EXPIRY,
          authorId: "admin-user-id",
          authorName: "Admin User",
          title: "",
        }),
      );
    });

    it("generates a draft-<id> slug when none is given", async () => {
      const { body } = await setup().call("POST /recipes/drafts", { body: {} });

      expect(at(body, "slug")).toBe(`draft-${textAt(body, "id").slice(0, 8)}`);
    });

    it("credits the Draft to the caller's email when the claims carry no name", async () => {
      const { persistence, call } = setup();

      const { body } = await call("POST /recipes/drafts", {
        claims: { sub: "admin-user-id", email: "admin@example.com", groups: ["admin"] },
        body: {},
      });

      expect(await persistence.getById(textAt(body, "id"))).toEqual(
        expect.objectContaining({ authorName: "admin@example.com" }),
      );
    });

    it("returns 400 invalid-request for a malformed body", async () => {
      expect(await setup().call("POST /recipes/drafts", { body: '{"slug":' })).toEqual(
        expect.objectContaining({ statusCode: 400, body: INVALID_REQUEST }),
      );
    });

    it.each(["BEANS", "  beans  ", "admin", "drafts"])(
      "returns 400 invalid-slug for %j",
      async (slug) => {
        const { statusCode, body } = await setup().call("POST /recipes/drafts", { body: { slug } });

        expect(statusCode).toBe(400);
        expect(body).toEqual({ error: "invalid-slug", message: expect.any(String), field: "slug" });
      },
    );

    it("returns 409 slug-taken when a live recipe holds the slug", async () => {
      const { statusCode, body } = await setup(
        publishedRecipeItem({ slug: "beans-on-toast" }),
      ).call("POST /recipes/drafts", {
        body: { slug: "beans-on-toast" },
      });

      expect(statusCode).toBe(409);
      expect(body).toEqual({
        error: "slug-taken",
        message: 'Slug "beans-on-toast" is already in use.',
      });
    });

    it("takes a slug held only by an expired Draft", async () => {
      const { statusCode } = await setup(expiredDraft()).call("POST /recipes/drafts", {
        body: { slug: "my-draft-recipe" },
      });

      expect(statusCode).toBe(201);
    });
  });

  describe("PATCH /recipes/{id}/publish", () => {
    it("publishes a ready Draft, returning it with processedAt composed and without imageStatus or an expiry", async () => {
      const { statusCode, body } = await setup(readyDraft()).call("PATCH /recipes/{id}/publish", {
        id: "recipe-uuid-1",
      });

      expect(statusCode).toBe(200);
      expect(body).toEqual(
        expect.objectContaining({
          status: "published",
          coverImage: { alt: "A bowl of lamb ragu", processedAt: 100 },
          steps: [{ stepId, order: 1, text: "Sear.", image: { alt: "seared", processedAt: 200 } }],
        }),
      );
      expect(body).not.toHaveProperty("imageStatus");
      expect(body).not.toHaveProperty("ttl");
    });

    it("returns 400 incomplete-recipe with field errors while an image is still processing", async () => {
      const { statusCode, body } = await setup(
        readyDraft({ imageStatus: { [stepKey]: 200 } }),
      ).call("PATCH /recipes/{id}/publish", {
        id: "recipe-uuid-1",
      });

      expect(statusCode).toBe(400);
      expect(body).toEqual({
        error: "incomplete-recipe",
        message: expect.any(String),
        fields: { coverImage: { processedAt: "Cover image still processing" } },
      });
    });

    it("returns 200 for a recipe that is already published", async () => {
      const { statusCode, body } = await setup(
        readyDraft({ status: "published", ttl: undefined }),
      ).call("PATCH /recipes/{id}/publish", {
        id: "recipe-uuid-1",
      });

      expect(statusCode).toBe(200);
      expect(at(body, "status")).toBe("published");
    });
  });

  describe("PATCH /recipes/{id}/unpublish", () => {
    it("turns a Published Recipe back into a Draft expiring in 30 days, without imageStatus", async () => {
      const { statusCode, body } = await setup(
        readyDraft({ status: "published", ttl: undefined }),
      ).call("PATCH /recipes/{id}/unpublish", {
        id: "recipe-uuid-1",
      });

      expect(statusCode).toBe(200);
      expect(body).toEqual(
        expect.objectContaining({
          status: "draft",
          ttl: FRESH_EXPIRY,
          coverImage: { alt: "A bowl of lamb ragu", processedAt: 100 },
        }),
      );
      expect(body).not.toHaveProperty("imageStatus");
    });

    it("returns 200 for a recipe that is already a Draft", async () => {
      const { statusCode, body } = await setup(readyDraft()).call("PATCH /recipes/{id}/unpublish", {
        id: "recipe-uuid-1",
      });

      expect(statusCode).toBe(200);
      expect(at(body, "ttl")).toBe(NOW_SECONDS + 60);
    });
  });

  describe("DELETE /recipes/{id}", () => {
    it.each([
      ["the author", CONTRIBUTOR],
      ["an admin", ADMIN],
    ])("lets %s delete the recipe", async (_, claims) => {
      const { persistence, call } = setup(readyDraft());

      const { statusCode, body } = await call("DELETE /recipes/{id}", {
        claims,
        id: "recipe-uuid-1",
      });

      expect(statusCode).toBe(200);
      expect(body).toEqual({ message: "Recipe deleted successfully" });
      expect(await persistence.getById("recipe-uuid-1")).toBeUndefined();
    });

    it("returns 403 forbidden when a contributor deletes another author's recipe, deleting nothing", async () => {
      const { persistence, call } = setup(readyDraft({ authorId: "other-contributor-id" }));

      expect(
        await call("DELETE /recipes/{id}", { claims: CONTRIBUTOR, id: "recipe-uuid-1" }),
      ).toEqual(expect.objectContaining({ statusCode: 403, body: FORBIDDEN }));
      expect(await persistence.getById("recipe-uuid-1")).toBeDefined();
    });
  });

  describe.each([
    "PATCH /recipes/{id}/publish",
    "PATCH /recipes/{id}/unpublish",
    "DELETE /recipes/{id}",
  ])("%s on a gone recipe", (routeKey) => {
    it.each([
      ["an expired Draft", expiredDraft()],
      ["a missing recipe", draftRecipeItem({ id: "another-id" })],
    ])("returns 404 recipe-not-found for %s", async (_, seeded) => {
      const { statusCode, body } = await setup(seeded).call(routeKey, { id: "recipe-uuid-1" });

      expect(statusCode).toBe(404);
      expect(body).toEqual(RECIPE_NOT_FOUND);
    });
  });
});
