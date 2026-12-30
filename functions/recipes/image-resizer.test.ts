import { Readable } from "node:stream";

import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { sdkStreamMixin } from "@smithy/util-stream";
import type { S3Event } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";

import { createImageResizer, handler } from "./image-resizer";
import type { RecipeRow } from "./recipe-persistence";
import { createInMemoryRecipePersistence } from "./recipe-persistence-memory";
import { createRecipeStore, type RecipeStore } from "./recipe-store";

const s3Mock = mockClient(S3Client);

const mockSharp = {
  resize: jest.fn().mockReturnThis(),
  webp: jest.fn().mockReturnThis(),
  toBuffer: jest.fn<() => Promise<Buffer>>().mockResolvedValue(Buffer.from("mock-image")),
};
jest.mock("sharp", () => jest.fn(() => mockSharp));

const BUCKET = "test-image-bucket";
const NOW = new Date("2026-12-19T12:00:00Z");
const STEP_ID = "9d904a59-e83f-43b8-9f40-fbdb3008974c";
const COVER_UPLOAD = "uploads/recipes/abc/cover";

const makeS3Event = (key: string, bucket = BUCKET): S3Event => {
  return {
    Records: [
      {
        eventVersion: "2.1",
        eventSource: "aws:s3",
        awsRegion: "eu-west-2",
        eventTime: NOW.toISOString(),
        eventName: "ObjectCreated:Put",
        userIdentity: { principalId: "test" },
        requestParameters: { sourceIPAddress: "127.0.0.1" },
        responseElements: { "x-amz-request-id": "test", "x-amz-id-2": "test" },
        s3: {
          s3SchemaVersion: "1.0",
          configurationId: "test",
          bucket: {
            name: bucket,
            ownerIdentity: { principalId: "test" },
            arn: `arn:aws:s3:::${bucket}`,
          },
          object: { key, size: 3, eTag: "test", sequencer: "0" },
        },
      },
    ],
  };
};

const recipeRow = (overrides: Record<string, unknown> = {}): RecipeRow => {
  return {
    id: "recipe-1",
    slug: "abc",
    status: "published",
    imageStatus: {},
    coverImage: { alt: "cover" },
    steps: [{ stepId: STEP_ID, text: "Step.", image: { alt: "step" } }],
    ...overrides,
  };
};

const setup = (...rows: RecipeRow[]) => {
  const store = createRecipeStore({
    persistence: createInMemoryRecipePersistence(rows),
    clock: () => NOW,
  });
  return { store, resize: createImageResizer({ store, s3: new S3Client({}), bucketName: BUCKET }) };
};

const putKeys = () =>
  s3Mock
    .commandCalls(PutObjectCommand)
    .flatMap((call) => call.args[0].input.Key ?? [])
    .sort();
const deletedSources = () =>
  s3Mock.commandCalls(DeleteObjectCommand).map((call) => call.args[0].input);
const deletedVariants = () =>
  s3Mock.commandCalls(DeleteObjectsCommand).flatMap((call) => {
    expect(call.args[0].input.Bucket).toBe(BUCKET);
    return call.args[0].input.Delete?.Objects?.flatMap((object) => object.Key ?? []) ?? [];
  });

const processedAtOf = async (store: RecipeStore) => {
  const result = await store.getById("recipe-1");
  if (result.outcome !== "ok") throw new Error("recipe missing");
  return {
    cover: result.recipe.coverImage?.processedAt,
    step: result.recipe.steps?.[0].image?.processedAt,
  };
};

describe("image resizer", () => {
  beforeEach(() => {
    s3Mock.reset();
    jest.clearAllMocks();
    s3Mock.on(GetObjectCommand).callsFake(() => ({
      Body: sdkStreamMixin(Readable.from([new Uint8Array([1, 2, 3])])),
    }));
    s3Mock.on(PutObjectCommand).resolves({});
    s3Mock.on(DeleteObjectCommand).resolves({});
    s3Mock.on(DeleteObjectsCommand).resolves({});
  });

  it("writes three WebP variants at the right widths and qualities", async () => {
    await setup(recipeRow()).resize(makeS3Event(COVER_UPLOAD));

    expect(putKeys()).toEqual([
      "recipes/abc/cover-full.webp",
      "recipes/abc/cover-medium.webp",
      "recipes/abc/cover-thumb.webp",
    ]);
    for (const call of s3Mock.commandCalls(PutObjectCommand)) {
      expect(call.args[0].input).toEqual(
        expect.objectContaining({ Bucket: BUCKET, ContentType: "image/webp" }),
      );
    }
    for (const [width, quality] of [
      [400, 80],
      [800, 85],
      [1200, 90],
    ]) {
      expect(mockSharp.resize).toHaveBeenCalledWith(width);
      expect(mockSharp.webp).toHaveBeenCalledWith({ quality });
    }
  });

  it("marks a cover image processed, then deletes the upload", async () => {
    const { store, resize } = setup(recipeRow());

    await resize(makeS3Event(COVER_UPLOAD));

    expect(await processedAtOf(store)).toEqual({ cover: NOW.getTime(), step: undefined });
    expect(deletedSources()).toEqual([{ Bucket: BUCKET, Key: COVER_UPLOAD }]);
    expect(deletedVariants()).toEqual([]);
  });

  it("marks a step image processed", async () => {
    const { store, resize } = setup(recipeRow());

    await resize(makeS3Event(`uploads/recipes/abc/step-${STEP_ID}`));

    expect(await processedAtOf(store)).toEqual({ cover: undefined, step: NOW.getTime() });
    expect(putKeys()).toContain(`recipes/abc/step-${STEP_ID}-full.webp`);
  });

  it.each<[string, RecipeRow[]]>([
    ["no recipe holds the slug", []],
    [
      "only an expired Draft holds the slug",
      [recipeRow({ status: "draft", ttl: NOW.getTime() / 1000 - 1 })],
    ],
  ])(
    "when %s, logs the skip, deletes the variants it wrote and deletes the upload",
    async (_, rows) => {
      const info = jest.spyOn(console, "info").mockImplementation(() => undefined);

      await expect(setup(...rows).resize(makeS3Event(COVER_UPLOAD))).resolves.toBeUndefined();

      expect(info).toHaveBeenCalledWith({
        event: "resizer.writeback.skipped",
        reason: "recipe_not_found",
        key: COVER_UPLOAD,
      });
      expect(deletedVariants().sort()).toEqual([
        "recipes/abc/cover-full.webp",
        "recipes/abc/cover-medium.webp",
        "recipes/abc/cover-thumb.webp",
      ]);
      expect(deletedSources()).toEqual([{ Bucket: BUCKET, Key: COVER_UPLOAD }]);
      info.mockRestore();
    },
  );

  it.each([
    ["an extra path segment", "uploads/recipes/abc/cover/extra"],
    ["an unknown slot", "uploads/recipes/abc/junk"],
    ["a step with an invalid ID", "uploads/recipes/abc/step-2"],
    ["a prefix other than uploads/recipes/", "uploads/not-recipes/x"],
  ])("skips a key with %s: no variants, logged, upload deleted", async (_, key) => {
    const info = jest.spyOn(console, "info").mockImplementation(() => undefined);
    const { store, resize } = setup(recipeRow());

    await expect(resize(makeS3Event(key))).resolves.toBeUndefined();

    expect(jest.requireMock("sharp")).not.toHaveBeenCalled();
    expect(s3Mock.commandCalls(GetObjectCommand)).toHaveLength(0);
    expect(putKeys()).toEqual([]);
    expect(await processedAtOf(store)).toEqual({ cover: undefined, step: undefined });
    expect(deletedSources()).toEqual([{ Bucket: BUCKET, Key: key }]);
    expect(info).toHaveBeenCalledWith({
      event: "resizer.writeback.skipped",
      reason: "unrecognised_key_shape",
      key,
    });
    info.mockRestore();
  });

  it("rethrows a store failure after writing the variants, keeping the upload for the retry", async () => {
    const { store } = setup(recipeRow());
    const failing: RecipeStore = {
      ...store,
      markImageProcessed: () => Promise.reject(new Error("throttled")),
    };

    await expect(
      createImageResizer({ store: failing, s3: new S3Client({}), bucketName: BUCKET })(
        makeS3Event(COVER_UPLOAD),
      ),
    ).rejects.toThrow("throttled");

    expect(putKeys()).toHaveLength(3);
    expect(deletedSources()).toEqual([]);
  });

  it("a retry after a failure stamps the image and deletes the upload", async () => {
    const { store } = setup(recipeRow());
    let calls = 0;
    const flaky: RecipeStore = {
      ...store,
      markImageProcessed: (image) =>
        ++calls === 1 ? Promise.reject(new Error("throttled")) : store.markImageProcessed(image),
    };
    const resize = createImageResizer({ store: flaky, s3: new S3Client({}), bucketName: BUCKET });

    await expect(resize(makeS3Event(COVER_UPLOAD))).rejects.toThrow("throttled");
    await resize(makeS3Event(COVER_UPLOAD));

    expect(await processedAtOf(store)).toEqual({ cover: NOW.getTime(), step: undefined });
    expect(deletedSources()).toEqual([{ Bucket: BUCKET, Key: COVER_UPLOAD }]);
  });
});

describe("image resizer entry point", () => {
  it.each(["TABLE_NAME", "IMAGE_BUCKET_NAME"])(
    "throws a clear error when %s is unset",
    async (name) => {
      process.env.TABLE_NAME = "recipes";
      process.env.IMAGE_BUCKET_NAME = BUCKET;
      delete process.env[name];
      try {
        await expect(handler(makeS3Event(COVER_UPLOAD))).rejects.toThrow(name);
      } finally {
        delete process.env.TABLE_NAME;
        delete process.env.IMAGE_BUCKET_NAME;
      }
    },
  );
});
