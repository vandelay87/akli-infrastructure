import { describe, expect, it } from "@jest/globals";

import { apiEvent, type ApiEventClaims, jsonBody } from "../api-event";
import { createRecipeImageHandler } from "./recipe-image-handler";
import type { RecipeRow } from "./recipe-persistence";
import { createInMemoryRecipePersistence } from "./recipe-persistence-memory";
import { createRecipeStore, UPLOAD_URL_SECONDS, type RecipeStore } from "./recipe-store";

const CONTRIBUTOR: ApiEventClaims = {
  sub: "contributor-user-id",
  email: "contributor@example.com",
  name: "Test Contributor",
  groups: ["contributor"],
};

const NOW = new Date("2026-12-19T12:00:00Z");
const NOW_SECONDS = NOW.getTime() / 1000;
const RECIPE_ID = "recipe-uuid-1";
const RECIPE_SLUG = "beans-on-toast";
const STEP_ID_A = "9d904a59-e83f-43b8-9f40-fbdb3008974c";
const STEP_ID_B = "b51ad2e3-2c3e-4b6e-9d3a-1f8e8b2a7c11";
const STEP_ID_NOT_IN_RECIPE = "cccccccc-cccc-4ccc-bccc-cccccccccccc";

const recipeRow = (overrides: Record<string, unknown> = {}): RecipeRow => {
  return {
    id: RECIPE_ID,
    slug: RECIPE_SLUG,
    status: "published",
    imageStatus: {},
    steps: [
      { stepId: STEP_ID_A, order: 1, text: "Toast the bread." },
      { stepId: STEP_ID_B, order: 2, text: "Heat the beans." },
    ],
    ...overrides,
  };
};

const setup = (...rows: RecipeRow[]) => {
  const store = createRecipeStore({
    persistence: createInMemoryRecipePersistence(rows),
    clock: () => NOW,
  });
  return { store, handler: createRecipeImageHandler(store) };
};

const ROUTE = "POST /recipes/images/upload-url";

const uploadRequest = (body: unknown) => apiEvent({ routeKey: ROUTE, body, claims: CONTRIBUTOR });

const expectedUrl = (key: string) => `memory://${key}?expiresIn=${UPLOAD_URL_SECONDS}`;

const requestUpload = async (
  handler: ReturnType<typeof createRecipeImageHandler>,
  body: unknown,
) => {
  const result = await handler(uploadRequest(body));
  return {
    statusCode: result.statusCode,
    body: jsonBody(result),
  };
};

describe("POST /recipes/images/upload-url", () => {
  it("returns 200 with only the upload URL for the cover", async () => {
    const { handler } = setup(recipeRow());

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: "cover" })).toEqual({
      statusCode: 200,
      body: { uploadUrl: expectedUrl(`uploads/recipes/${RECIPE_SLUG}/cover`) },
    });
  });

  it("ignores a stray stepId on a cover request", async () => {
    const { handler } = setup(recipeRow());

    expect(
      await requestUpload(handler, { recipeId: RECIPE_ID, imageType: "cover", stepId: STEP_ID_A }),
    ).toEqual({
      statusCode: 200,
      body: { uploadUrl: expectedUrl(`uploads/recipes/${RECIPE_SLUG}/cover`) },
    });
  });

  it("returns the step image's upload URL", async () => {
    const { handler } = setup(recipeRow());

    expect(
      await requestUpload(handler, { recipeId: RECIPE_ID, imageType: "step", stepId: STEP_ID_A }),
    ).toEqual({
      statusCode: 200,
      body: { uploadUrl: expectedUrl(`uploads/recipes/${RECIPE_SLUG}/step-${STEP_ID_A}`) },
    });
  });

  it("holds the Slug Lock while the upload is in progress", async () => {
    const { handler, store } = setup(recipeRow());

    await requestUpload(handler, { recipeId: RECIPE_ID, imageType: "cover" });

    expect(await store.patch(RECIPE_ID, { slug: "beans-on-sourdough" })).toEqual({
      outcome: "slug_locked",
    });
  });

  it("returns 400 when a step upload arrives without a stepId", async () => {
    const { handler } = setup(recipeRow());

    expect(await requestUpload(handler, { recipeId: RECIPE_ID, imageType: "step" })).toEqual({
      statusCode: 400,
      body: { error: "missing-fields", message: expect.any(String), fields: ["stepId"] },
    });
  });

  it.each([["not-a-uuid"], ["12345"], ["00000000-0000-0000-0000-000000000000"]])(
    "returns 400 invalid-step-id for %s",
    async (stepId) => {
      const { handler } = setup(recipeRow());

      expect(
        await requestUpload(handler, { recipeId: RECIPE_ID, imageType: "step", stepId }),
      ).toEqual({
        statusCode: 400,
        body: { error: "invalid-step-id", message: expect.any(String) },
      });
    },
  );

  it("returns 404 step-not-found for a step the recipe doesn't have", async () => {
    const { handler } = setup(recipeRow());

    expect(
      await requestUpload(handler, {
        recipeId: RECIPE_ID,
        imageType: "step",
        stepId: STEP_ID_NOT_IN_RECIPE,
      }),
    ).toEqual({
      statusCode: 404,
      body: { error: "step-not-found", message: expect.any(String) },
    });
  });

  it.each<[string, RecipeRow[]]>([
    ["a missing recipe", []],
    ["an expired Draft", [recipeRow({ status: "draft", ttl: NOW_SECONDS - 1 })]],
    ["a recipe with no slug", [recipeRow({ slug: undefined })]],
  ])("returns 404 recipe-not-found for %s", async (_, rows) => {
    const { handler } = setup(...rows);

    for (const body of [
      { recipeId: RECIPE_ID, imageType: "cover" },
      { recipeId: RECIPE_ID, imageType: "step", stepId: STEP_ID_A },
    ]) {
      expect(await requestUpload(handler, body)).toEqual({
        statusCode: 404,
        body: { error: "recipe-not-found", message: expect.any(String) },
      });
    }
  });

  it("returns 409 conflict when the slug changes while the upload is being recorded", async () => {
    const store: RecipeStore = {
      ...setup().store,
      startImageUpload: () => Promise.resolve({ outcome: "conflict" }),
    };

    expect(
      await requestUpload(createRecipeImageHandler(store), {
        recipeId: RECIPE_ID,
        imageType: "cover",
      }),
    ).toEqual({
      statusCode: 409,
      body: { error: "conflict", message: expect.any(String) },
    });
  });

  it.each([
    [["recipeId"], { imageType: "cover" }],
    [["imageType"], { recipeId: RECIPE_ID }],
    [["recipeId", "imageType"], {}],
  ])("returns 400 missing-fields naming %j", async (fields, body) => {
    const { handler } = setup(recipeRow());

    expect(await requestUpload(handler, body)).toEqual({
      statusCode: 400,
      body: { error: "missing-fields", message: expect.any(String), fields },
    });
  });

  it.each([["banana"], ["Cover"], [7]])(
    "returns 400 invalid-field for imageType %j",
    async (imageType) => {
      const { handler } = setup(recipeRow());

      expect(
        await requestUpload(handler, { recipeId: RECIPE_ID, imageType, stepId: STEP_ID_A }),
      ).toEqual({
        statusCode: 400,
        body: { error: "invalid-field", message: expect.any(String), field: "imageType" },
      });
    },
  );

  it.each([[5], [true], [{ id: RECIPE_ID }], [[RECIPE_ID]]])(
    "returns 400 invalid-field for recipeId %j",
    async (recipeId) => {
      const { handler } = setup(recipeRow());

      expect(await requestUpload(handler, { recipeId, imageType: "cover" })).toEqual({
        statusCode: 400,
        body: { error: "invalid-field", message: expect.any(String), field: "recipeId" },
      });
    },
  );

  it("returns 400 invalid-request for a malformed body", async () => {
    const { handler } = setup(recipeRow());

    expect(await requestUpload(handler, "{not json")).toEqual({
      statusCode: 400,
      body: { error: "invalid-request", message: expect.any(String) },
    });
  });

  it("returns 500 when the store fails", async () => {
    const store: RecipeStore = {
      ...setup().store,
      startImageUpload: async () => Promise.reject(new Error("boom")),
    };

    expect(
      await requestUpload(createRecipeImageHandler(store), {
        recipeId: RECIPE_ID,
        imageType: "cover",
      }),
    ).toEqual({
      statusCode: 500,
      body: { error: "internal", message: expect.any(String) },
    });
  });
});

describe("Unknown route", () => {
  it("returns 404", async () => {
    const { handler } = setup();

    const result = await handler(apiEvent({ routeKey: "GET /unknown" }));

    expect({ statusCode: result.statusCode, body: jsonBody(result) }).toEqual({
      statusCode: 404,
      body: { error: "not-found", message: expect.any(String) },
    });
  });
});
