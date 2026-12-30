import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import { mockClient } from "aws-sdk-client-mock";

import { createOriginCheck } from "./paper-plane-origin";

const SECRET_ARN =
  "arn:aws:secretsmanager:eu-west-2:123456789012:secret:paper-plane/origin-verify-AbCdEf";
const SECRET = "cloudfront-origin-secret";
const NOW = Date.UTC(2026, 0, 1);

describe("Paper Plane origin check", () => {
  const secretsMock = mockClient(SecretsManagerClient);

  beforeEach(() => {
    secretsMock.reset();
    secretsMock
      .on(GetSecretValueCommand, { SecretId: SECRET_ARN })
      .resolves({ SecretString: SECRET });
  });
  afterAll(() => secretsMock.restore());

  const originCheck = () =>
    createOriginCheck({
      client: new SecretsManagerClient({ region: "eu-west-2" }),
      secretArn: SECRET_ARN,
    });

  it("trusts a request carrying the origin secret", async () => {
    expect(await originCheck()({ "x-origin-verify": SECRET }, NOW)).toBe(true);
  });

  it.each([
    ["no origin header", {}],
    ["the wrong origin header", { "x-origin-verify": "guessed-secret" }],
  ])("does not trust a request with %s", async (_label, headers) => {
    expect(await originCheck()(headers, NOW)).toBe(false);
  });

  it("reads the secret once for many requests, not on every request", async () => {
    const isFromCloudFront = originCheck();

    for (let n = 0; n < 3; n++)
      await isFromCloudFront({ "x-origin-verify": SECRET }, NOW + n * 1000);

    expect(secretsMock.commandCalls(GetSecretValueCommand)).toHaveLength(1);
  });

  it("reads the secret again after five minutes, so a rotated secret is picked up", async () => {
    const isFromCloudFront = originCheck();

    await isFromCloudFront({ "x-origin-verify": SECRET }, NOW);
    await isFromCloudFront({ "x-origin-verify": SECRET }, NOW + 4 * 60_000);
    await isFromCloudFront({ "x-origin-verify": SECRET }, NOW + 6 * 60_000);

    expect(secretsMock.commandCalls(GetSecretValueCommand)).toHaveLength(2);
  });

  it("trusts nothing while the secret cannot be read, and reads it again on the next request", async () => {
    secretsMock
      .on(GetSecretValueCommand)
      .rejectsOnce(new Error("Secrets Manager is down"))
      .resolves({ SecretString: SECRET });
    const isFromCloudFront = originCheck();

    expect(await isFromCloudFront({ "x-origin-verify": SECRET }, NOW)).toBe(false);
    expect(await isFromCloudFront({ "x-origin-verify": SECRET }, NOW + 1000)).toBe(true);
  });
});
