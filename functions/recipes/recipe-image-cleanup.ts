import type { AttributeValue } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import type { DynamoDBStreamEvent } from "aws-lambda";

import { processedPrefix, uploadPrefix } from "./recipe-image";

export interface RecipeImageCleanupDeps {
  readonly s3: S3Client;
  readonly bucketName: string;
}

export const createRecipeImageCleanup = ({ s3, bucketName }: RecipeImageCleanupDeps) => {
  const deleteKeys = async (keys: readonly string[]): Promise<void> => {
    if (keys.length === 0) return;
    const result = await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucketName,
        Delete: { Objects: keys.map((Key) => ({ Key })) },
      }),
    );
    if (result.Errors?.length)
      throw new Error(
        `Could not delete recipe images: ${result.Errors.map(({ Key, Code }) => `${Key} (${Code})`).join(", ")}`,
      );
  };

  const removeOlderThan = async (prefix: string, removedAt: Date): Promise<void> => {
    let token: string | undefined;
    do {
      const page = await s3.send(
        new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix, ContinuationToken: token }),
      );
      const older = (page.Contents ?? []).filter(
        ({ Key, LastModified }) => Key && LastModified && LastModified < removedAt,
      );
      await deleteKeys(older.map(({ Key }) => Key!));
      token = page.NextContinuationToken;
    } while (token);
  };

  return async (event: DynamoDBStreamEvent): Promise<void> => {
    for (const record of event.Records) {
      if (record.eventName !== "REMOVE") continue;
      const { OldImage: oldImage, ApproximateCreationDateTime: removedAtSeconds } =
        record.dynamodb ?? {};
      const { slug } = oldImage ? unmarshall(oldImage as Record<string, AttributeValue>) : {};
      if (typeof slug !== "string")
        throw new Error(`Stream record ${record.eventID} has no old image with a slug`);
      if (removedAtSeconds === undefined)
        throw new Error(`Stream record ${record.eventID} has no ApproximateCreationDateTime`);
      const removedAt = new Date(removedAtSeconds * 1000);
      for (const prefix of [processedPrefix(slug), uploadPrefix(slug)])
        await removeOlderThan(prefix, removedAt);
    }
  };
};

const s3Client = new S3Client({});

export const handler = async (event: DynamoDBStreamEvent): Promise<void> => {
  const bucketName = process.env.IMAGE_BUCKET_NAME;
  if (!bucketName) throw new Error("IMAGE_BUCKET_NAME not set");
  await createRecipeImageCleanup({ s3: s3Client, bucketName })(event);
};
