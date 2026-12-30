import type { Design, Throw } from "@akli-dev/paper-plane";
import {
  CALM_CONDITIONS,
  deriveSilhouette,
  isValidThrow,
  SIMULATION_VERSION,
  simulateFlight,
  validateDesign,
} from "@akli-dev/paper-plane";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";

import { isObject } from "../guards";
import type { Body, HttpResult, Routes } from "../http-handler";
import { createHttpHandler, error, json } from "../http-handler";
import type { EntriesStore, NewBest } from "./paper-plane-entries";
import { createDynamoEntriesStore } from "./paper-plane-entries-dynamodb";
import { isEntryId, leaderboardPage, publicFields } from "./paper-plane-leaderboard";
import { checkDisplayName } from "./paper-plane-names";
import type { OriginCheck } from "./paper-plane-origin";
import { createOriginCheck } from "./paper-plane-origin";
import type { Limit, RateLimiter } from "./paper-plane-rate-limiter";
import { createDynamoRateLimiter } from "./paper-plane-rate-limiter-dynamodb";
import { createRescore } from "./paper-plane-rescore";

/** Player IDs are `crypto.randomUUID()` values minted by the browser. */
const PLAYER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalidName = ({ reason, message }: { reason: string; message: string }) =>
  error(400, "invalid-name", message, { reason });
const invalidPlayer = () => error(400, "invalid-player", "Player ID must be a UUID.");
const noEntry = () => error(404, "no-entry", "This player has no leaderboard entry yet.");
const unknownEntry = () => error(404, "no-entry", "There is no leaderboard entry with this ID.");
const invalidCursor = () =>
  error(400, "invalid-cursor", "Start the leaderboard from the top again.");

/** Writes (submit and rename) one player may make per minute. */
const PLAYER_LIMIT: Limit = { max: 20, windowSeconds: 60 };
/** Writes one IP address may make per minute, looser for players sharing a network. */
const IP_LIMIT: Limit = { max: 60, windowSeconds: 60 };

const rateLimited = (retryAfterSeconds: number): HttpResult => {
  const response = error(429, "rate-limited", "Too many requests. Wait a minute and try again.");
  return {
    ...response,
    headers: { ...response.headers, "Retry-After": String(retryAfterSeconds) },
  };
};

const invalidDesign = (reasons: unknown[]) =>
  error(400, "invalid-design", "This plane cannot be flown.", { reasons });

const numberOrNaN = (value: unknown): number => (typeof value === "number" ? value : Number.NaN);

/**
 * Only the fields a design has, so nothing else the client sent is stored. A
 * field of the wrong type becomes one `validateDesign` rejects.
 */
const toDesign = (sent: Body): Design => ({
  wing: Array.isArray(sent.wing)
    ? sent.wing.map((point: unknown) => ({
        x: isObject(point) ? numberOrNaN(point.x) : Number.NaN,
        y: isObject(point) ? numberOrNaN(point.y) : Number.NaN,
      }))
    : [],
  noseFolds: numberOrNaN(sent.noseFolds),
  elevatorBend: numberOrNaN(sent.elevatorBend),
  wingtipFold: numberOrNaN(sent.wingtipFold),
});

const isPlayerId = (value: unknown): value is string => {
  return typeof value === "string" && PLAYER_ID.test(value);
};

/**
 * A throw on the grid the game produces (0.5° angles, whole-percent power,
 * whole-centimetre release height), keeping only a throw's fields.
 */
const asThrow = (value: unknown): Throw | undefined => {
  if (!isValidThrow(value)) return undefined;
  const { angle, power, releaseHeight } = value;
  return { angle, power, releaseHeight };
};

export interface PaperPlaneHandlerDeps {
  entries: EntriesStore;
  limiter: RateLimiter;
  isFromCloudFront: OriginCheck;
  clock: () => Date;
}

export const createPaperPlaneRoutes = ({
  entries,
  limiter,
  isFromCloudFront,
  clock,
}: PaperPlaneHandlerDeps): Routes => {
  const { rescoreEntry } = createRescore(entries);

  /**
   * The viewer's IP address. Through api.akli.dev, CloudFront connects to the
   * API itself and passes the viewer on as `CloudFront-Viewer-Address`
   * (`ip:port`; an IPv6 address may or may not be bracketed). It is only
   * trusted on a request that proves it came through CloudFront; any other
   * request is limited by its connecting address.
   */
  const clientIp = async (event: APIGatewayProxyEventV2): Promise<string> => {
    const viewer = event.headers?.["cloudfront-viewer-address"];
    if (!viewer || !(await isFromCloudFront(event.headers, clock().getTime())))
      return event.requestContext.http.sourceIp;
    return viewer.replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
  };

  /** Counts a write against `key`, or returns the 429 to send if it is over `limit`. */
  const limit = async (key: string, max: Limit): Promise<HttpResult | undefined> => {
    const allowance = await limiter.take(key, max, clock().getTime());
    return allowance.allowed ? undefined : rateLimited(allowance.retryAfterSeconds);
  };

  const limitIp = async (event: APIGatewayProxyEventV2) =>
    limit(`ip#${await clientIp(event)}`, IP_LIMIT);
  const limitPlayer = (playerId: string) => limit(`player#${playerId}`, PLAYER_LIMIT);

  const submit = async (event: APIGatewayProxyEventV2, body: Body): Promise<HttpResult> => {
    const ipLimited = await limitIp(event);
    if (ipLimited) return ipLimited;

    if (body.simulationVersion !== SIMULATION_VERSION) {
      return error(
        409,
        "version-mismatch",
        "Paper Plane has been updated. Please reload to keep playing.",
      );
    }

    if (!isPlayerId(body.playerId)) return invalidPlayer();
    const playerId = body.playerId;

    const playerLimited = await limitPlayer(playerId);
    if (playerLimited) return playerLimited;

    if (!isObject(body.design)) return invalidDesign([]);
    const design = toDesign(body.design);
    const validation = validateDesign(design);
    if (!validation.valid) return invalidDesign(validation.reasons);

    const thrown = asThrow(body.throw);
    if (!thrown) {
      return error(
        400,
        "invalid-throw",
        "Throws need an angle from -30° to 60° in 0.5° steps, a power from 0 to 100 in 1% steps " +
          "and a release height from 50 to 220 cm in whole centimetres.",
      );
    }

    const name = checkDisplayName(body.displayName);
    if (!name.valid) return invalidName(name);

    // The distance is always the server's own: anything the client claims is ignored.
    const { distance } = simulateFlight(design, thrown, CALM_CONDITIONS);

    const best: NewBest = {
      playerId,
      displayName: name.name,
      design,
      throw: thrown,
      distance,
      silhouette: deriveSilhouette(design),
      simulationVersion: SIMULATION_VERSION,
      now: clock().toISOString(),
    };
    let newBest = await entries.putIfBest(best);

    // Mid-deploy, before the rescore reaches it, the stored best may still
    // carry a distance from older physics. Judge against today's distance.
    if (!newBest) {
      const stored = await entries.getEntry(playerId);
      if (stored && stored.simulationVersion < SIMULATION_VERSION) {
        await rescoreEntry(stored);
        newBest = await entries.putIfBest(best);
      }
    }

    const bestDistance = newBest
      ? distance
      : ((await entries.getEntry(playerId))?.distance ?? distance);
    const rank = await entries.rankOf(bestDistance);

    return json(200, { distance, newBest, rank });
  };

  const rename = async (event: APIGatewayProxyEventV2, body: Body): Promise<HttpResult> => {
    const ipLimited = await limitIp(event);
    if (ipLimited) return ipLimited;

    const playerId = event.pathParameters?.playerId;
    if (!isPlayerId(playerId)) return invalidPlayer();

    const playerLimited = await limitPlayer(playerId);
    if (playerLimited) return playerLimited;

    const name = checkDisplayName(body.displayName);
    if (!name.valid) return invalidName(name);

    const renamed = await entries.rename(playerId, name.name, clock().toISOString());
    if (!renamed) return noEntry();
    return json(200, { displayName: name.name });
  };

  const playerEntry = async (event: APIGatewayProxyEventV2): Promise<HttpResult> => {
    const playerId = event.pathParameters?.playerId;
    if (!isPlayerId(playerId)) return invalidPlayer();

    const entry = await entries.getEntry(playerId);
    if (!entry) return noEntry();

    return json(200, {
      entryId: entry.entryId,
      rank: await entries.rankOf(entry.distance),
      ...publicFields(entry),
    });
  };

  const list = async (event: APIGatewayProxyEventV2): Promise<HttpResult> => {
    const page = await leaderboardPage(entries, event.queryStringParameters?.cursor);
    return page ? json(200, page) : invalidCursor();
  };

  /**
   * Flies the entry's stored design and throw again. The simulation is
   * deterministic, and rescoring keeps stored distances on the current
   * version, so this is the flight that earned the distance.
   */
  const replay = async (event: APIGatewayProxyEventV2): Promise<HttpResult> => {
    const entryId = event.pathParameters?.entryId;
    if (!isEntryId(entryId)) return unknownEntry();

    const playerId = await entries.playerIdOfEntry(entryId);
    const entry = playerId === undefined ? undefined : await entries.getEntry(playerId);
    if (!entry) return unknownEntry();

    const { path } = simulateFlight(entry.design, entry.throw, CALM_CONDITIONS);

    return json(200, { entryId, ...publicFields(entry), flightPath: path });
  };

  return {
    "POST /paper-plane/submissions": {
      body: "required",
      run: ({ event, body }) => submit(event, body),
    },
    "PUT /paper-plane/players/{playerId}/name": {
      body: "required",
      run: ({ event, body }) => rename(event, body),
    },
    "GET /paper-plane/players/{playerId}": { run: ({ event }) => playerEntry(event) },
    "GET /paper-plane/entries": { run: ({ event }) => list(event) },
    "GET /paper-plane/entries/{entryId}/replay": { run: ({ event }) => replay(event) },
  };
};

export const createPaperPlaneHandler = (deps: PaperPlaneHandlerDeps) =>
  createHttpHandler(createPaperPlaneRoutes(deps));

const dynamo = new DynamoDBClient({});

export const routes = createPaperPlaneRoutes({
  entries: createDynamoEntriesStore({
    client: DynamoDBDocumentClient.from(dynamo),
    tableName: process.env.TABLE_NAME ?? "",
  }),
  limiter: createDynamoRateLimiter({
    client: dynamo,
    tableName: process.env.RATE_LIMIT_TABLE_NAME ?? "",
  }),
  isFromCloudFront: createOriginCheck({
    client: new SecretsManagerClient({}),
    secretArn: process.env.ORIGIN_SECRET_ARN ?? "",
  }),
  clock: () => new Date(),
});

export const handler = createHttpHandler(routes);
