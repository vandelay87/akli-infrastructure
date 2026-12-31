import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import { unreachable } from "../guards";
import type {
  AuthRoute,
  AuthRouteRequest,
  Claims,
  HttpResult,
  RouteRequest,
  Routes,
} from "../http-handler";
import { createHttpHandler, error, hasGroup, json } from "../http-handler";
import { isValidSlug } from "./recipe-image";
import type { Recipe } from "./recipe-persistence";
import { createDynamoRecipePersistence } from "./recipe-persistence-dynamodb";
import {
  createRecipeStore,
  type InvalidFieldCode,
  type ReadOutcome,
  type RecipeStore,
} from "./recipe-store";

const s3Client = new S3Client({});

const IMAGE_BUCKET_NAME = process.env.IMAGE_BUCKET_NAME ?? "";

const recipeBody = ({
  uploadsLapseAt: _uploadsLapseAt,
  ...recipe
}: Recipe): Record<string, unknown> => {
  return recipe;
};

const lightweightRecipe = (recipe: Recipe): Record<string, unknown> => {
  return {
    id: recipe.id,
    title: recipe.title,
    slug: recipe.slug,
    coverImage: recipe.coverImage,
    tags: recipe.tags,
    prepTime: recipe.prepTime,
    cookTime: recipe.cookTime,
    servings: recipe.servings,
    createdAt: recipe.createdAt,
  };
};

const lightweightAdminRecipe = (recipe: Recipe): Record<string, unknown> => {
  return { ...lightweightRecipe(recipe), status: recipe.status, updatedAt: recipe.updatedAt };
};

const ADMIN_GROUP = "admin";

const isAdmin = (claims: Claims) => hasGroup(claims, ADMIN_GROUP);

const recipeNotFound = () => error(404, "recipe-not-found", "There is no such recipe.");

const recipeOrNotFound = (result: ReadOutcome) =>
  result.outcome === "not_found" ? recipeNotFound() : json(200, recipeBody(result.recipe));

const INVALID_FIELD_MESSAGES: Record<InvalidFieldCode, (field: string) => string> = {
  "invalid-field": (field) => `The ${field} field has the wrong type.`,
  "invalid-slug": () => "The slug must be lowercase words joined by hyphens.",
  "invalid-step-id": () => "Every step needs a UUID stepId.",
  "duplicate-step-id": () => "Two steps share a stepId.",
};

const invalidField = (code: InvalidFieldCode, field: string) =>
  error(400, code, INVALID_FIELD_MESSAGES[code](field), { field });

const slugTaken = (slug: unknown) =>
  error(409, "slug-taken", `Slug "${String(slug)}" is already in use.`);

/** A route only an admin may call. */
const adminOnly = (run: (request: AuthRouteRequest) => Promise<HttpResult>): AuthRoute => {
  return {
    auth: true,
    run: async (request) =>
      isAdmin(request.claims)
        ? run(request)
        : error(403, "forbidden", "Only an admin can do this."),
  };
};

const withPathParameter = <R extends RouteRequest>(
  name: string,
  run: (request: R, value: string) => Promise<HttpResult>,
) => {
  return async (request: R): Promise<HttpResult> => {
    const value = request.event.pathParameters?.[name];
    return value
      ? run(request, value)
      : error(400, "missing-fields", `${name} is required.`, { fields: [name] });
  };
};

export const createRecipeRoutes = (store: RecipeStore): Routes => {
  const ownerOrAdmin = (
    run: (request: AuthRouteRequest, id: string) => Promise<HttpResult>,
  ): AuthRoute => ({
    auth: true,
    run: withPathParameter("id", async (request: AuthRouteRequest, id) => {
      const existing = await store.getById(id);
      if (existing.outcome === "not_found") return recipeNotFound();
      if (existing.recipe.authorId !== request.claims.sub && !isAdmin(request.claims)) {
        return error(
          403,
          "forbidden",
          "Only the author or an admin can edit or delete this recipe.",
        );
      }
      return run(request, id);
    }),
  });

  return {
    "GET /recipes/tags": { run: async () => json(200, await store.tagCounts()) },

    "GET /recipes": {
      run: async () => json(200, (await store.listPublished()).map(lightweightRecipe)),
    },

    "GET /recipes/{slug}": {
      run: withPathParameter("slug", async (_, slug) => {
        return recipeOrNotFound(await store.getPublishedBySlug(slug));
      }),
    },

    "GET /recipes/admin": adminOnly(async () =>
      json(200, (await store.listForAdmin()).map(lightweightAdminRecipe)),
    ),

    "GET /recipes/admin/{id}": adminOnly(
      withPathParameter("id", async (_, id) => {
        return recipeOrNotFound(await store.getById(id));
      }),
    ),

    "GET /me/recipes": {
      auth: true,
      run: async ({ claims }) => json(200, (await store.listByAuthor(claims.sub)).map(recipeBody)),
    },

    "POST /recipes/drafts": adminOnly(async ({ body, claims }) => {
      const slug = typeof body.slug === "string" ? body.slug : undefined;
      if (slug !== undefined && !isValidSlug(slug)) return invalidField("invalid-slug", "slug");

      const result = await store.create({
        slug,
        author: { id: claims.sub, name: claims.name ?? claims.email ?? "" },
      });
      if (result.outcome === "slug_taken") return slugTaken(slug);

      return json(201, { id: result.recipe.id, slug: result.recipe.slug });
    }),

    "PATCH /recipes/{id}": ownerOrAdmin(async ({ body }, id) => {
      const result = await store.patch(id, body);
      switch (result.outcome) {
        case "ok":
          return json(200, recipeBody(result.recipe));
        case "not_found":
          return recipeNotFound();
        case "invalid_field":
          return invalidField(result.code, result.field);
        case "slug_taken":
          return slugTaken(body.slug);
        case "slug_locked":
          return error(
            409,
            "slug-locked",
            "Cannot change slug after images have been uploaded. Delete uploaded images first.",
          );
        case "conflict":
          return error(409, "conflict", "Recipe was modified by another request. Please retry.");
        default:
          return unreachable(result);
      }
    }),

    "PATCH /recipes/{id}/publish": adminOnly(
      withPathParameter("id", async (_, id) => {
        const result = await store.publish(id);
        if (result.outcome === "not_found") return recipeNotFound();
        if (result.outcome === "invalid")
          return error(400, "incomplete-recipe", "The recipe is not ready to publish.", {
            fields: result.errors,
          });
        return json(200, recipeBody(result.recipe));
      }),
    ),

    "PATCH /recipes/{id}/unpublish": adminOnly(
      withPathParameter("id", async (_, id) => {
        return recipeOrNotFound(await store.unpublish(id));
      }),
    ),

    "DELETE /recipes/{id}": ownerOrAdmin(async (_, id) => {
      if ((await store.delete(id)).outcome === "not_found") return recipeNotFound();
      return json(200, { message: "Recipe deleted successfully" });
    }),
  };
};

export const createRecipeHandler = (store: RecipeStore) =>
  createHttpHandler(createRecipeRoutes(store));

export const routes = createRecipeRoutes(
  createRecipeStore({
    persistence: createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
      s3: s3Client,
      tableName: process.env.TABLE_NAME ?? "",
      bucketName: IMAGE_BUCKET_NAME,
    }),
    clock: () => new Date(),
  }),
);

export const handler = createHttpHandler(routes);
