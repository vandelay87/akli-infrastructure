import { timingSafeEqual } from "crypto";

import { GetSecretValueCommand, type SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

/**
 * Whether a request came through api.akli.dev. The API's own execute-api URL
 * is public, so CloudFront proves it with a secret `X-Origin-Verify` origin
 * header (see ApiStack). Only such a request's CloudFront headers, like the
 * viewer's address, can be trusted.
 */
export type OriginCheck = (
  headers: Record<string, string | undefined> | undefined,
  nowMs: number,
) => Promise<boolean>;

/** How long a container keeps the secret before reading it again, so a rotated secret is picked up. */
const CACHE_MS = 5 * 60_000;

export interface OriginCheckConfig {
  client: SecretsManagerClient;
  secretArn: string;
}

export const createOriginCheck = ({ client, secretArn }: OriginCheckConfig): OriginCheck => {
  let cached: { secret: Promise<string>; expiresAt: number } | undefined;

  /** The secret, read at most once per `CACHE_MS`. A failed read is not kept. */
  const readSecret = (nowMs: number): Promise<string> => {
    if (!cached || nowMs >= cached.expiresAt) {
      const secret = client
        .send(new GetSecretValueCommand({ SecretId: secretArn }))
        .then(({ SecretString }) => {
          if (!SecretString) throw new Error("The origin secret is empty");
          return SecretString;
        });
      const entry = { secret, expiresAt: nowMs + CACHE_MS };
      secret.catch(() => {
        if (cached === entry) cached = undefined;
      });
      cached = entry;
    }
    return cached.secret;
  };

  /**
   * True only when the request carries the origin secret. When the secret
   * cannot be read, nothing is trusted, so requests are still served, limited
   * by their connecting address.
   */
  return async (headers, nowMs) => {
    const sent = headers?.["x-origin-verify"];
    if (!sent) return false;
    let secret: string;
    try {
      secret = await readSecret(nowMs);
    } catch {
      return false;
    }
    const expected = Buffer.from(secret);
    const actual = Buffer.from(sent);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
};
