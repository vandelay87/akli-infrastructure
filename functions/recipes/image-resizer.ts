import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { S3Event } from "aws-lambda";
import sharp from "sharp";

import { VARIANTS, parseUploadKey, variantKeys, type Variant } from "./recipe-image";
import { createDynamoRecipePersistence } from "./recipe-persistence-dynamodb";
import { createRecipeStore, type RecipeStore } from "./recipe-store";

const VARIANT_SIZING: Record<Variant, { readonly width: number; readonly quality: number }> = {
  thumb: { width: 400, quality: 80 },
  medium: { width: 800, quality: 85 },
  full: { width: 1200, quality: 90 },
};

type SkipReason = "unrecognised_key_shape" | "recipe_not_found";

export interface ImageResizerDeps {
  readonly store: RecipeStore;
  readonly s3: S3Client;
  readonly bucketName: string;
}

export const createImageResizer = ({ store, s3, bucketName }: ImageResizerDeps) => {
  return async (event: S3Event): Promise<void> => {
    for (const record of event.Records) {
      const key = record.s3.object.key;
      const sourceBucket = record.s3.bucket.name;
      const deleteSource = () =>
        s3.send(new DeleteObjectCommand({ Bucket: sourceBucket, Key: key }));
      const logSkip = (reason: SkipReason) =>
        console.info({ event: "resizer.writeback.skipped", reason, key });

      const image = parseUploadKey(key);
      if (!image) {
        logSkip("unrecognised_key_shape");
        await deleteSource();
        continue;
      }

      const source = await s3.send(new GetObjectCommand({ Bucket: sourceBucket, Key: key }));
      const imageBuffer = Buffer.from(await source.Body!.transformToByteArray());
      const keys = variantKeys(image);

      await Promise.all(
        VARIANTS.map(async (variant) => {
          const { width, quality } = VARIANT_SIZING[variant];
          const body = await sharp(imageBuffer).resize(width).webp({ quality }).toBuffer();
          await s3.send(
            new PutObjectCommand({
              Bucket: bucketName,
              Key: keys[variant],
              ContentType: "image/webp",
              Body: body,
            }),
          );
        }),
      );

      if ((await store.markImageProcessed(image)).outcome === "not_found") {
        logSkip("recipe_not_found");
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: bucketName,
            Delete: { Objects: Object.values(keys).map((Key) => ({ Key })) },
          }),
        );
      }

      await deleteSource();
    }
  };
};

const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3Client = new S3Client({});

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} not set`);
  return value;
};

export const handler = async (event: S3Event): Promise<void> => {
  const bucketName = requireEnv("IMAGE_BUCKET_NAME");
  const tableName = requireEnv("TABLE_NAME");
  const store = createRecipeStore({
    persistence: createDynamoRecipePersistence({
      client: dynamo,
      s3: s3Client,
      tableName,
      bucketName,
    }),
    clock: () => new Date(),
  });
  await createImageResizer({ store, s3: s3Client, bucketName })(event);
};
