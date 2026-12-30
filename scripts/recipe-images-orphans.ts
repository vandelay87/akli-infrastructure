import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import { PROCESSED_PREFIX, UPLOAD_PREFIX } from "../functions/recipes/recipe-image";
import type { RecipePersistence } from "../functions/recipes/recipe-persistence";
import { createDynamoRecipePersistence } from "../functions/recipes/recipe-persistence-dynamodb";

/**
 * Removes recipe images orphaned before the stream cleanup existed: every
 * slug prefix under the processed and upload prefixes that no recipe row
 * holds. Run once by the owner with their own AWS credentials. See the
 * README, "Orphaned recipe images".
 */

export interface Outcome {
  code: number;
  message: string;
}

export interface OrphanDeps {
  readonly persistence: RecipePersistence;
  readonly s3: S3Client;
  readonly bucketName: string;
  readonly startedAt: Date;
}

const slugPrefixesUnder = async (
  root: string,
  { s3, bucketName }: OrphanDeps,
): Promise<string[]> => {
  const prefixes: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: root,
        Delimiter: "/",
        ContinuationToken: token,
      }),
    );
    prefixes.push(...(page.CommonPrefixes ?? []).map(({ Prefix }) => Prefix!));
    token = page.NextContinuationToken;
  } while (token);
  return prefixes;
};

const slugOf = (root: string, prefix: string): string => prefix.slice(root.length, -1);

const orphanedPrefixes = async (deps: OrphanDeps): Promise<string[]> => {
  const orphaned: string[] = [];
  for (const root of [PROCESSED_PREFIX, UPLOAD_PREFIX]) {
    for (const prefix of await slugPrefixesUnder(root, deps)) {
      const holders = await deps.persistence.findBySlug(slugOf(root, prefix));
      if (holders.length === 0) orphaned.push(prefix);
    }
  }
  return orphaned;
};

const deletePrefix = async (
  prefix: string,
  { s3, bucketName, startedAt }: OrphanDeps,
): Promise<void> => {
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix, ContinuationToken: token }),
    );
    const objects = (page.Contents ?? [])
      .filter(({ LastModified }) => LastModified && LastModified < startedAt)
      .map(({ Key }) => ({ Key: Key! }));
    if (objects.length > 0) {
      const result = await s3.send(
        new DeleteObjectsCommand({ Bucket: bucketName, Delete: { Objects: objects } }),
      );
      if (result.Errors?.length)
        throw new Error(
          `Could not delete under ${prefix}: ${result.Errors.map(({ Key, Code }) => `${Key} (${Code})`).join(", ")}`,
        );
    }
    token = page.NextContinuationToken;
  } while (token);
};

const USAGE = [
  "Usage:",
  "  pnpm recipe-images:orphans          report orphaned prefixes",
  "  pnpm recipe-images:orphans --apply  delete them",
].join("\n");

/**
 * Reports the orphaned prefixes, or deletes them given `--apply`. Exit code 0
 * on success, 2 for bad usage.
 */
export const removeOrphanedImages = async (args: string[], deps: OrphanDeps): Promise<Outcome> => {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--apply"))
    return { code: 2, message: USAGE };
  const orphaned = await orphanedPrefixes(deps);
  const list = orphaned.map((prefix) => `  ${prefix}`).join("\n");
  if (args.includes("--apply")) {
    for (const prefix of orphaned) await deletePrefix(prefix, deps);
    return { code: 0, message: `Deleted ${orphaned.length} orphaned prefixes:\n${list}` };
  }
  return {
    code: 0,
    message: `Would delete ${orphaned.length} orphaned prefixes:\n${list}\nRun again with --apply to delete them.`,
  };
};

const REGION = "eu-west-2";

const productionDeps = async (): Promise<OrphanDeps> => {
  const { Account } = await new STSClient({ region: REGION }).send(
    new GetCallerIdentityCommand({}),
  );
  const s3 = new S3Client({ region: REGION });
  const bucketName = `akli-recipe-images-${Account}-${REGION}`;
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
  return {
    persistence: createDynamoRecipePersistence({ client, s3, tableName: "recipes", bucketName }),
    s3,
    bucketName,
    startedAt: new Date(),
  };
};

if (require.main === module) {
  productionDeps()
    .then((deps) => removeOrphanedImages(process.argv.slice(2), deps))
    .then(
      ({ code, message }) => {
        if (code === 0) console.log(message);
        else console.error(message);
        process.exitCode = code;
      },
      (error: unknown) => {
        console.error(error);
        process.exitCode = 1;
      },
    );
}
