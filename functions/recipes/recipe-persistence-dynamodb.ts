import type { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import {
  DeleteCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
  type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { unmarshall } from "@aws-sdk/util-dynamodb";

import { isObject, unreachable } from "../guards";
import { processedKey, uploadKey, variantKeys } from "./recipe-image";
import {
  applyChange,
  commitFailure,
  numberMapOf,
  recipeFromRow,
  tagsOf,
  type Precondition,
  type Recipe,
  type RecipePersistence,
  type RecipeRow,
} from "./recipe-persistence";

export interface TableIndex {
  readonly name: string;
  readonly hashKey: string;
  readonly rangeKey?: string;
  readonly projection: "ALL" | "KEYS_ONLY";
}

export const RECIPES_TABLE_SCHEMA = {
  hashKey: "id",
  indexes: {
    status: {
      name: "status-createdAt-index",
      hashKey: "status",
      rangeKey: "createdAt",
      projection: "ALL",
    },
    author: {
      name: "authorId-createdAt-index",
      hashKey: "authorId",
      rangeKey: "createdAt",
      projection: "ALL",
    },
    slug: { name: "slug-index", hashKey: "slug", projection: "KEYS_ONLY" },
  },
} as const satisfies { hashKey: string; indexes: Record<string, TableIndex> };

const { indexes } = RECIPES_TABLE_SCHEMA;

interface Condition {
  readonly ConditionExpression: string;
  readonly ExpressionAttributeNames: Record<string, string>;
  readonly ExpressionAttributeValues?: Record<string, unknown>;
}

const LIVE = "attribute_exists(#cId) AND (attribute_not_exists(#cTtl) OR #cTtl > :cNow)";
const AT_SLUG = `${LIVE} AND #cSlug = :cSlug`;

const uploadsLapsed = (
  uploadKeys: readonly string[],
): Pick<Condition, "ConditionExpression" | "ExpressionAttributeNames"> & {
  ExpressionAttributeValues: Record<string, unknown>;
} => {
  if (uploadKeys.length === 0) {
    return {
      ConditionExpression: "(attribute_not_exists(#cUploads) OR size(#cUploads) = :cZero)",
      ExpressionAttributeNames: { "#cUploads": "uploadsInProgress" },
      ExpressionAttributeValues: { ":cZero": 0 },
    };
  }
  return {
    ConditionExpression: [
      "size(#cUploads) = :cUploadCount",
      ...uploadKeys.map((_, index) => `#cUploads.#cU${index} <= :cNow`),
    ].join(" AND "),
    ExpressionAttributeNames: {
      "#cUploads": "uploadsInProgress",
      ...Object.fromEntries(uploadKeys.map((key, index) => [`#cU${index}`, key])),
    },
    ExpressionAttributeValues: { ":cUploadCount": uploadKeys.length },
  };
};

const conditionFor = (
  precondition: Precondition,
  uploadKeys: readonly string[] = [],
): Condition => {
  switch (precondition.kind) {
    case "absent":
      return {
        ConditionExpression: "attribute_not_exists(#cId)",
        ExpressionAttributeNames: { "#cId": "id" },
      };
    case "live":
      return {
        ConditionExpression: LIVE,
        ExpressionAttributeNames: { "#cId": "id", "#cTtl": "ttl" },
        ExpressionAttributeValues: { ":cNow": precondition.nowSeconds },
      };
    case "expired_draft":
      return {
        ConditionExpression: "#cStatus = :cDraft AND #cTtl <= :cNow",
        ExpressionAttributeNames: { "#cStatus": "status", "#cTtl": "ttl" },
        ExpressionAttributeValues: { ":cDraft": "draft", ":cNow": precondition.nowSeconds },
      };
    case "at_slug":
      return {
        ConditionExpression: AT_SLUG,
        ExpressionAttributeNames: { "#cId": "id", "#cTtl": "ttl", "#cSlug": "slug" },
        ExpressionAttributeValues: {
          ":cNow": precondition.nowSeconds,
          ":cSlug": precondition.slug,
        },
      };
    case "slug_unlocked": {
      const uploads = uploadsLapsed(uploadKeys);
      return {
        ConditionExpression: `${AT_SLUG} AND (attribute_not_exists(#cImageStatus) OR size(#cImageStatus) = :cZero) AND ${uploads.ConditionExpression}`,
        ExpressionAttributeNames: {
          "#cId": "id",
          "#cTtl": "ttl",
          "#cSlug": "slug",
          "#cImageStatus": "imageStatus",
          ...uploads.ExpressionAttributeNames,
        },
        ExpressionAttributeValues: {
          ":cNow": precondition.nowSeconds,
          ":cSlug": precondition.slug,
          ":cZero": 0,
          ...uploads.ExpressionAttributeValues,
        },
      };
    }
    default:
      return unreachable(precondition);
  }
};

const S3_DELETE_LIMIT = 1000;

const isConditionFailure = (
  error: unknown,
): error is Pick<ConditionalCheckFailedException, "Item"> =>
  isObject(error) && error.name === "ConditionalCheckFailedException";

export interface DynamoRecipePersistenceConfig {
  readonly client: DynamoDBDocumentClient;
  readonly s3: S3Client;
  readonly tableName: string;
  readonly bucketName: string;
  readonly pageSize?: number;
}

export const createDynamoRecipePersistence = ({
  client,
  s3,
  tableName,
  bucketName,
  pageSize,
}: DynamoRecipePersistenceConfig): RecipePersistence => {
  const queryAll = async (
    input: Omit<QueryCommandInput, "TableName" | "ExclusiveStartKey" | "Limit">,
  ): Promise<RecipeRow[]> => {
    const rows: RecipeRow[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const page = await client.send(
        new QueryCommand({
          ...input,
          TableName: tableName,
          Limit: pageSize,
          ExclusiveStartKey: startKey,
        }),
      );
      rows.push(...(page.Items ?? []));
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    return rows;
  };

  const deleteKeys = async (keys: readonly string[]): Promise<void> => {
    for (let start = 0; start < keys.length; start += S3_DELETE_LIMIT) {
      const objects = keys.slice(start, start + S3_DELETE_LIMIT).map((Key) => ({ Key }));
      const result = await s3.send(
        new DeleteObjectsCommand({ Bucket: bucketName, Delete: { Objects: objects } }),
      );
      if (result.Errors?.length)
        console.error("Partial S3 delete failure while deleting recipe images", result.Errors);
    }
  };

  const ensureEmptyMaps = async (id: string, attributes: readonly string[]): Promise<void> => {
    if (attributes.length === 0) return;
    try {
      await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { id },
          UpdateExpression: `SET ${attributes.map((_, index) => `#m${index} = if_not_exists(#m${index}, :empty)`).join(", ")}`,
          ConditionExpression: "attribute_exists(#id)",
          ExpressionAttributeNames: {
            "#id": "id",
            ...Object.fromEntries(attributes.map((attribute, index) => [`#m${index}`, attribute])),
          },
          ExpressionAttributeValues: { ":empty": {} },
        }),
      );
    } catch (error) {
      if (!isConditionFailure(error)) throw error;
    }
  };

  const uploadsOf = async (id: string): Promise<Record<string, number>> => {
    const result = await client.send(
      new GetCommand({
        TableName: tableName,
        Key: { id },
        ConsistentRead: true,
        ProjectionExpression: "#uploads",
        ExpressionAttributeNames: { "#uploads": "uploadsInProgress" },
      }),
    );
    return numberMapOf(result.Item?.uploadsInProgress);
  };

  const getById = async (id: string): Promise<Recipe | undefined> => {
    const result = await client.send(
      new GetCommand({ TableName: tableName, Key: { id }, ConsistentRead: true }),
    );
    return result.Item ? recipeFromRow(result.Item) : undefined;
  };

  const queryIndex = (
    index: TableIndex,
    value: string,
    options: Pick<QueryCommandInput, "ScanIndexForward"> & { tagsOnly?: boolean } = {},
  ) =>
    queryAll({
      IndexName: index.name,
      KeyConditionExpression: "#key = :value",
      ExpressionAttributeNames: {
        "#key": index.hashKey,
        ...(options.tagsOnly ? { "#tags": "tags" } : {}),
      },
      ExpressionAttributeValues: { ":value": value },
      ScanIndexForward: options.ScanIndexForward,
      ...(options.tagsOnly ? { ProjectionExpression: "#tags" } : {}),
    });

  return {
    getById,

    async findBySlug(slug) {
      const keys = await queryIndex(indexes.slug, slug);
      const ids = keys.map(({ id }) => id).filter((id) => typeof id === "string");
      const holders = await Promise.all(ids.map(getById));
      return holders.filter((recipe): recipe is Recipe => recipe !== undefined);
    },

    async queryByStatus(status) {
      return (await queryIndex(indexes.status, status, { ScanIndexForward: false })).map(
        recipeFromRow,
      );
    },

    async queryByAuthor(authorId) {
      return (await queryIndex(indexes.author, authorId, { ScanIndexForward: false })).map(
        recipeFromRow,
      );
    },

    async publishedTags() {
      const rows = await queryIndex(indexes.status, "published", { tagsOnly: true });
      return rows.map((row) => tagsOf(row.tags));
    },

    async commit(id, change, precondition) {
      const { set, remove = [], forgetImages = [], startUpload, markProcessed } = change;
      await ensureEmptyMaps(id, [
        ...(forgetImages.length > 0 || markProcessed ? ["imageStatus"] : []),
        ...(startUpload || markProcessed ? ["uploadsInProgress"] : []),
      ]);
      const condition = conditionFor(
        precondition,
        precondition.kind === "slug_unlocked" ? Object.keys(await uploadsOf(id)) : [],
      );
      const lapsedUploads = startUpload
        ? Object.entries(await uploadsOf(id))
            .filter(
              ([key, lapsesAt]) =>
                lapsesAt <= startUpload.nowSeconds && key !== processedKey(startUpload.image),
            )
            .map(([key]) => key)
        : [];
      const setNames = Object.keys(set).filter((attribute) => attribute !== "id");
      const sets = [
        ...setNames.map((_, index) => `#s${index} = :s${index}`),
        ...(startUpload ? ["#uploads.#upload = :uploadLapsesAt"] : []),
        ...(markProcessed ? ["#imageStatus.#processed = :processedAt"] : []),
      ];
      const removals = [
        ...remove.map((_, index) => `#r${index}`),
        ...forgetImages.map((_, index) => `#imageStatus.#f${index}`),
        ...(markProcessed ? ["#uploads.#processed"] : []),
        ...lapsedUploads.map((_, index) => `#uploads.#lapsed${index}`),
      ];
      const clauses = [
        sets.length > 0 ? `SET ${sets.join(", ")}` : "",
        removals.length > 0 ? `REMOVE ${removals.join(", ")}` : "",
      ];
      try {
        const result = await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { id },
            UpdateExpression: clauses.filter(Boolean).join(" "),
            ConditionExpression: [
              `(${condition.ConditionExpression})`,
              ...lapsedUploads.map((_, index) => `#uploads.#lapsed${index} <= :uploadsNow`),
            ].join(" AND "),
            ExpressionAttributeNames: {
              ...condition.ExpressionAttributeNames,
              ...Object.fromEntries(setNames.map((attribute, index) => [`#s${index}`, attribute])),
              ...Object.fromEntries(remove.map((attribute, index) => [`#r${index}`, attribute])),
              ...(forgetImages.length > 0 || markProcessed
                ? { "#imageStatus": "imageStatus" }
                : {}),
              ...(startUpload || markProcessed ? { "#uploads": "uploadsInProgress" } : {}),
              ...Object.fromEntries(
                forgetImages.map((image, index) => [`#f${index}`, processedKey(image)]),
              ),
              ...(startUpload ? { "#upload": processedKey(startUpload.image) } : {}),
              ...(markProcessed ? { "#processed": processedKey(markProcessed.image) } : {}),
              ...Object.fromEntries(lapsedUploads.map((key, index) => [`#lapsed${index}`, key])),
            },
            ExpressionAttributeValues: {
              ...condition.ExpressionAttributeValues,
              ...Object.fromEntries(
                setNames.map((attribute, index) => [`:s${index}`, set[attribute]]),
              ),
              ...(startUpload ? { ":uploadLapsesAt": startUpload.lapsesAt } : {}),
              ...(lapsedUploads.length > 0 ? { ":uploadsNow": startUpload?.nowSeconds } : {}),
              ...(markProcessed ? { ":processedAt": markProcessed.processedAt } : {}),
            },
            ReturnValues: "ALL_OLD",
            ReturnValuesOnConditionCheckFailure: "ALL_OLD",
          }),
        );
        const previous: RecipeRow | undefined = result.Attributes;
        return {
          committed: true,
          recipe: recipeFromRow(applyChange(id, previous, change)),
          ...(previous ? { previous: recipeFromRow(previous) } : {}),
        };
      } catch (error) {
        if (isConditionFailure(error)) {
          const current = error.Item;
          return {
            committed: false,
            reason: commitFailure(precondition, current ? unmarshall(current) : undefined),
          };
        }
        throw error;
      }
    },

    async deleteRow(id, precondition) {
      try {
        await client.send(
          new DeleteCommand({ TableName: tableName, Key: { id }, ...conditionFor(precondition) }),
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    },

    async deleteImages(images) {
      await deleteKeys(images.flatMap((image) => Object.values(variantKeys(image))));
    },

    async presignUpload(image, expiresInSeconds) {
      return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucketName, Key: uploadKey(image) }), {
        expiresIn: expiresInSeconds,
      });
    },
  };
};
