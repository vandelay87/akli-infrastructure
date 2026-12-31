import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  type ListObjectsV2CommandInput,
} from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it } from "@jest/globals";
import { mockClient } from "aws-sdk-client-mock";

import type { RecipeRow } from "../../functions/recipes/recipe-persistence";
import { createInMemoryRecipePersistence } from "../../functions/recipes/recipe-persistence-memory";
import { removeOrphanedImages } from "../../scripts/recipe-images-orphans";

const BUCKET = "recipe-images-test";
const STARTED_AT = new Date("2026-12-19T12:00:00.000Z");
const BEFORE_START = new Date("2026-06-01T00:00:00.000Z");
const PAGE_SIZE = 2;

const s3Mock = mockClient(S3Client);

/**
 * An in-memory bucket behind the mocked S3 client. Listings honour `Prefix`
 * and `Delimiter` and come back two entries a page, so every caller has to
 * follow continuation tokens. Like S3's, a token resumes after the last key
 * returned, so deleting a page while listing skips nothing. Objects are
 * last modified before the run started unless given in `writtenDuringRun`.
 */
const fakeBucket = (keys: string[], writtenDuringRun: string[] = []) => {
  const objects = new Set([...keys, ...writtenDuringRun]);
  const lastModified = (key: string) =>
    writtenDuringRun.includes(key) ? new Date(STARTED_AT.getTime() + 1000) : BEFORE_START;

  s3Mock.on(ListObjectsV2Command).callsFake((input: ListObjectsV2CommandInput) => {
    expect(input.Bucket).toBe(BUCKET);
    const prefix = input.Prefix ?? "";
    const matching = [...objects].filter((key) => key.startsWith(prefix)).sort();
    const entries = input.Delimiter
      ? [
          ...new Set(
            matching.map((key) => {
              const rest = key.slice(prefix.length);
              const cut = rest.indexOf(input.Delimiter!);
              return cut === -1 ? key : `${prefix}${rest.slice(0, cut + 1)}`;
            }),
          ),
        ]
      : matching;
    const after = input.ContinuationToken;
    const remaining = after === undefined ? entries : entries.filter((entry) => entry > after);
    const page = remaining.slice(0, PAGE_SIZE);
    const next = remaining.length > PAGE_SIZE ? page[page.length - 1] : undefined;
    return {
      Contents: page
        .filter((entry) => !input.Delimiter || !entry.endsWith(input.Delimiter))
        .map((Key) => ({ Key, LastModified: lastModified(Key) })),
      CommonPrefixes: input.Delimiter
        ? page.filter((entry) => entry.endsWith(input.Delimiter!)).map((Prefix) => ({ Prefix }))
        : undefined,
      IsTruncated: next !== undefined,
      NextContinuationToken: next,
    };
  });

  s3Mock
    .on(DeleteObjectsCommand)
    .callsFake((input: { Bucket: string; Delete: { Objects: { Key: string }[] } }) => {
      expect(input.Bucket).toBe(BUCKET);
      for (const { Key } of input.Delete.Objects) objects.delete(Key);
      return {};
    });

  return objects;
};

const imagesOf = (slug: string) => [
  `recipes/${slug}/cover-thumb.webp`,
  `recipes/${slug}/cover-medium.webp`,
  `recipes/${slug}/cover-full.webp`,
  `uploads/recipes/${slug}/cover`,
];

const recipe = (id: string, slug: string, extra: Partial<RecipeRow> = {}): RecipeRow => ({
  id,
  slug,
  status: "published",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

const run = (args: string[], rows: RecipeRow[]) => {
  return removeOrphanedImages(args, {
    persistence: createInMemoryRecipePersistence(rows),
    s3: new S3Client({}),
    bucketName: BUCKET,
    startedAt: STARTED_AT,
  });
};

beforeEach(() => {
  s3Mock.reset();
});

describe("dry run", () => {
  it("reports the orphaned prefixes and deletes nothing", async () => {
    const keys = [...imagesOf("pancakes"), ...imagesOf("gone-soup"), ...imagesOf("old-stew")];
    const bucket = fakeBucket(keys);

    const result = await run([], [recipe("r1", "pancakes")]);

    expect(result.code).toBe(0);
    expect(result.message).toContain("recipes/gone-soup/");
    expect(result.message).toContain("uploads/recipes/old-stew/");
    expect(result.message).not.toContain("pancakes");
    expect(result.message).toContain("--apply");
    expect([...bucket].sort()).toEqual([...keys].sort());
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });
});

describe("--apply", () => {
  it("deletes every object under the orphaned prefixes and nothing else", async () => {
    const stepImages = (slug: string) => [
      `recipes/${slug}/step-a-thumb.webp`,
      `recipes/${slug}/step-b-thumb.webp`,
      `uploads/recipes/${slug}/step-a`,
    ];
    const kept = [...imagesOf("pancakes"), ...stepImages("pancakes")];
    const bucket = fakeBucket([
      ...kept,
      ...imagesOf("gone-soup"),
      ...stepImages("gone-soup"),
      ...imagesOf("old-stew"),
    ]);

    const result = await run(["--apply"], [recipe("r1", "pancakes")]);

    expect(result.code).toBe(0);
    expect(result.message).toContain("recipes/gone-soup/");
    expect(result.message).toContain("uploads/recipes/old-stew/");
    expect([...bucket].sort()).toEqual([...kept].sort());
  });

  it("keeps the images of an expired Draft that DynamoDB has not deleted yet", async () => {
    const bucket = fakeBucket([...imagesOf("stale-draft"), ...imagesOf("gone-soup")]);

    const result = await run(
      ["--apply"],
      [recipe("r1", "stale-draft", { status: "draft", ttl: 1 })],
    );

    expect(result.message).not.toContain("stale-draft");
    expect([...bucket].sort()).toEqual(imagesOf("stale-draft").sort());
  });

  it("keeps an object written under an orphaned prefix after the run started", async () => {
    const newUpload = "uploads/recipes/gone-soup/cover";
    const bucket = fakeBucket(
      imagesOf("gone-soup").filter((key) => key !== newUpload),
      [newUpload],
    );

    await run(["--apply"], []);

    expect([...bucket]).toEqual([newUpload]);
  });
});

describe("usage", () => {
  it.each([
    ["a mistyped flag", ["--aply"]],
    ["an extra argument", ["--apply", "pancakes"]],
  ])("prints usage and touches nothing given %s", async (_why, args) => {
    fakeBucket(imagesOf("gone-soup"));

    const result = await run(args, []);

    expect(result.code).toBe(2);
    expect(result.message).toContain("Usage");
    expect(s3Mock.calls()).toHaveLength(0);
  });
});
