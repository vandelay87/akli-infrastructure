import { join } from "node:path";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mockClient } from "aws-sdk-client-mock";

import { byName, terraformTable } from "../terraform-table";
import { coverImageOf, stepImageOf } from "./recipe-image";
import { createDynamoRecipePersistence, RECIPES_TABLE_SCHEMA } from "./recipe-persistence-dynamodb";

jest.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: jest.fn<() => Promise<string>>().mockResolvedValue("https://signed.example/upload"),
}));

const RECIPES_TF = join(__dirname, "../../terraform/prod/recipes.tf");

describe("RECIPES_TABLE_SCHEMA", () => {
  it("matches the recipes table's key and indexes in Terraform", () => {
    const terraform = terraformTable(RECIPES_TF, "recipes");

    expect(terraform.indexes).toHaveLength(3);
    expect({
      hashKey: RECIPES_TABLE_SCHEMA.hashKey,
      indexes: Object.values(RECIPES_TABLE_SCHEMA.indexes).sort(byName),
    }).toEqual({
      hashKey: terraform.hashKey,
      indexes: terraform.indexes.sort(byName),
    });
  });
});

describe("deleting Recipe Images", () => {
  const s3Mock = mockClient(S3Client);

  beforeEach(() => {
    s3Mock.reset();
  });
  afterAll(() => s3Mock.restore());

  const persistence = () =>
    createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" })),
      s3: new S3Client({ region: "eu-west-2" }),
      tableName: "recipes",
      bucketName: "recipe-images",
    });

  const deletedKeys = () =>
    s3Mock.commandCalls(DeleteObjectsCommand).flatMap((call) => {
      expect(call.args[0].input.Bucket).toBe("recipe-images");
      return call.args[0].input.Delete?.Objects?.flatMap((object) => object.Key ?? []) ?? [];
    });

  it("deletes each image's three variants", async () => {
    s3Mock.on(DeleteObjectsCommand).resolves({});

    await persistence().deleteImages([
      coverImageOf("lamb-ragu"),
      stepImageOf("lamb-ragu", "step-1"),
    ]);

    expect(deletedKeys().sort()).toEqual([
      "recipes/lamb-ragu/cover-full.webp",
      "recipes/lamb-ragu/cover-medium.webp",
      "recipes/lamb-ragu/cover-thumb.webp",
      "recipes/lamb-ragu/step-step-1-full.webp",
      "recipes/lamb-ragu/step-step-1-medium.webp",
      "recipes/lamb-ragu/step-step-1-thumb.webp",
    ]);
  });

  it("deletes past 1,000 keys in more than one request", async () => {
    s3Mock.on(DeleteObjectsCommand).resolves({});
    const images = Array.from({ length: 400 }, (_, index) =>
      stepImageOf("lamb-ragu", `step-${index}`),
    );

    await persistence().deleteImages(images);

    expect(s3Mock.commandCalls(DeleteObjectsCommand).length).toBeGreaterThan(1);
    expect(new Set(deletedKeys()).size).toBe(1200);
  });

  it("sends nothing for no images", async () => {
    await persistence().deleteImages([]);

    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it("logs a partial failure without throwing", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    s3Mock
      .on(DeleteObjectsCommand)
      .resolves({ Errors: [{ Key: "recipes/lamb-ragu/cover-thumb.webp", Code: "AccessDenied" }] });

    await expect(persistence().deleteImages([coverImageOf("lamb-ragu")])).resolves.toBeUndefined();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("presigning an upload", () => {
  it("signs a PUT to the image's upload key in the image bucket, for the given lifetime", async () => {
    const persistence = createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" })),
      s3: new S3Client({ region: "eu-west-2" }),
      tableName: "recipes",
      bucketName: "recipe-images",
    });

    expect(await persistence.presignUpload(stepImageOf("lamb-ragu", "step-1"), 900)).toBe(
      "https://signed.example/upload",
    );

    const [, command, options] = jest.mocked(getSignedUrl).mock.calls[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toEqual({
      Bucket: "recipe-images",
      Key: "uploads/recipes/lamb-ragu/step-step-1",
    });
    expect(options).toEqual({ expiresIn: 900 });
  });
});
