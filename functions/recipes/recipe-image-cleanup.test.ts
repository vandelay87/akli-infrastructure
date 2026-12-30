import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  type _Object,
} from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it } from "@jest/globals";
import type { DynamoDBRecord, DynamoDBStreamEvent } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";

import { createRecipeImageCleanup, handler } from "./recipe-image-cleanup";

const s3Mock = mockClient(S3Client);

const BUCKET = "recipe-images";
const REMOVED_AT_SECONDS = Date.parse("2026-12-19T12:00:00Z") / 1000;
const BEFORE = new Date("2026-12-19T11:59:59Z");
const AT = new Date("2026-12-19T12:00:00Z");
const AFTER = new Date("2026-12-19T12:00:01Z");

const record = (
  eventName: DynamoDBRecord["eventName"],
  slug: string | null = "lamb-ragu",
): DynamoDBRecord => {
  return {
    eventName,
    dynamodb: {
      ApproximateCreationDateTime: REMOVED_AT_SECONDS,
      OldImage: { id: { S: "recipe-1" }, ...(slug ? { slug: { S: slug } } : {}) },
    },
  };
};

const event = (...records: DynamoDBRecord[]): DynamoDBStreamEvent => ({ Records: records });

const objects = (prefix: string, count: number, lastModified: Date, from = 0): _Object[] =>
  Array.from({ length: count }, (_, index) => ({
    Key: `${prefix}object-${from + index}`,
    LastModified: lastModified,
  }));

const deletedKeys = () =>
  s3Mock.commandCalls(DeleteObjectsCommand).flatMap((call) => {
    expect(call.args[0].input.Bucket).toBe(BUCKET);
    return call.args[0].input.Delete?.Objects?.map((object) => object.Key) ?? [];
  });

const cleanup = () =>
  createRecipeImageCleanup({ s3: new S3Client({ region: "eu-west-2" }), bucketName: BUCKET });

describe("recipe image cleanup", () => {
  beforeEach(() => {
    s3Mock.reset();
    s3Mock.on(ListObjectsV2Command).resolves({});
    s3Mock.on(DeleteObjectsCommand).resolves({});
  });

  it("deletes a removed recipe's processed and uploaded images, paging through both prefixes", async () => {
    s3Mock
      .on(ListObjectsV2Command, { Bucket: BUCKET, Prefix: "recipes/lamb-ragu/" })
      .resolvesOnce({
        Contents: objects("recipes/lamb-ragu/", 1000, BEFORE),
        NextContinuationToken: "page-2",
      })
      .resolvesOnce({ Contents: objects("recipes/lamb-ragu/", 3, BEFORE, 1000) });
    s3Mock
      .on(ListObjectsV2Command, { Bucket: BUCKET, Prefix: "uploads/recipes/lamb-ragu/" })
      .resolvesOnce({
        Contents: objects("uploads/recipes/lamb-ragu/", 1, BEFORE),
        NextContinuationToken: "up-2",
      })
      .resolvesOnce({ Contents: objects("uploads/recipes/lamb-ragu/", 1, BEFORE, 1) });

    await cleanup()(event(record("REMOVE")));

    const deleted = deletedKeys();
    expect(deleted).toHaveLength(1005);
    expect(new Set(deleted).size).toBe(1005);
    expect(deleted).toContain("recipes/lamb-ragu/object-1002");
    expect(deleted).toContain("uploads/recipes/lamb-ragu/object-1");
  });

  it("keeps objects modified at or after the removal, which may belong to a new recipe on the slug", async () => {
    s3Mock.on(ListObjectsV2Command, { Prefix: "recipes/lamb-ragu/" }).resolves({
      Contents: [
        { Key: "recipes/lamb-ragu/cover-thumb.webp", LastModified: BEFORE },
        { Key: "recipes/lamb-ragu/cover-medium.webp", LastModified: AT },
        { Key: "recipes/lamb-ragu/cover-full.webp", LastModified: AFTER },
      ],
    });
    s3Mock.on(ListObjectsV2Command, { Prefix: "uploads/recipes/lamb-ragu/" }).resolves({
      Contents: [{ Key: "uploads/recipes/lamb-ragu/cover", LastModified: AFTER }],
    });

    await cleanup()(event(record("REMOVE")));

    expect(deletedKeys()).toEqual(["recipes/lamb-ragu/cover-thumb.webp"]);
  });

  it("ignores records that are not removals", async () => {
    s3Mock
      .on(ListObjectsV2Command)
      .resolves({ Contents: objects("recipes/lamb-ragu/", 2, BEFORE) });

    await cleanup()(event(record("INSERT"), record("MODIFY")));

    expect(s3Mock.commandCalls(ListObjectsV2Command)).toHaveLength(0);
    expect(deletedKeys()).toEqual([]);
  });

  it("fails the batch when S3 cannot delete an object, so the removal is retried", async () => {
    s3Mock
      .on(ListObjectsV2Command, { Prefix: "recipes/lamb-ragu/" })
      .resolves({ Contents: objects("recipes/lamb-ragu/", 1, BEFORE) });
    s3Mock
      .on(DeleteObjectsCommand)
      .resolves({ Errors: [{ Key: "recipes/lamb-ragu/object-0", Code: "AccessDenied" }] });

    await expect(cleanup()(event(record("REMOVE")))).rejects.toThrow("recipes/lamb-ragu/object-0");
  });

  it("fails a removal it cannot read a slug from, so it reaches the failure queue", async () => {
    await expect(cleanup()(event(record("REMOVE", null)))).rejects.toThrow("slug");
  });

  it("fails without IMAGE_BUCKET_NAME", async () => {
    delete process.env.IMAGE_BUCKET_NAME;

    await expect(handler(event(record("REMOVE")))).rejects.toThrow("IMAGE_BUCKET_NAME");
  });
});
