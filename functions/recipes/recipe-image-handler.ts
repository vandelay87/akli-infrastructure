import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import { unreachable } from "../guards";
import type { Routes } from "../http-handler";
import { createHttpHandler, error, json, missingFields } from "../http-handler";
import { isValidStepId, type Slot } from "./recipe-image";
import { createDynamoRecipePersistence } from "./recipe-persistence-dynamodb";
import { createRecipeStore, type RecipeStore } from "./recipe-store";

export const createRecipeImageRoutes = (store: RecipeStore): Routes => {
  return {
    "POST /recipes/images/upload-url": {
      auth: true,
      run: async ({ body }) => {
        const missing = missingFields(body, ["recipeId", "imageType"]);
        if (missing) return missing;
        if (typeof body.recipeId !== "string")
          return error(400, "invalid-field", "The recipeId must be a string.", {
            field: "recipeId",
          });
        if (body.imageType !== "cover" && body.imageType !== "step") {
          return error(400, "invalid-field", "The imageType must be cover or step.", {
            field: "imageType",
          });
        }

        let slot: Slot;
        if (body.imageType === "cover") {
          slot = { kind: "cover" };
        } else {
          const missingStepId = missingFields(body, ["stepId"]);
          if (missingStepId) return missingStepId;
          if (typeof body.stepId !== "string" || !isValidStepId(body.stepId))
            return error(400, "invalid-step-id", "The stepId must be a UUID.");
          slot = { kind: "step", stepId: body.stepId };
        }

        const result = await store.startImageUpload(body.recipeId, slot);
        switch (result.outcome) {
          case "ok":
            return json(200, { uploadUrl: result.uploadUrl });
          case "not_found":
            return error(404, "recipe-not-found", "There is no such recipe.");
          case "step_not_found":
            return error(404, "step-not-found", "The recipe has no step with this stepId.");
          case "conflict":
            return error(409, "conflict", "Recipe was modified by another request. Please retry.");
          default:
            return unreachable(result);
        }
      },
    },
  };
};

export const createRecipeImageHandler = (store: RecipeStore) =>
  createHttpHandler(createRecipeImageRoutes(store));

export const routes = createRecipeImageRoutes(
  createRecipeStore({
    persistence: createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
      s3: new S3Client({}),
      tableName: process.env.TABLE_NAME ?? "",
      bucketName: process.env.IMAGE_BUCKET_NAME ?? "",
    }),
    clock: () => new Date(),
  }),
);

export const handler = createHttpHandler(routes);
