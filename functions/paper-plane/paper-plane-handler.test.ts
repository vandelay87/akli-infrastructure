import { CALM_CONDITIONS, deriveSilhouette, simulateFlight } from "@akli-dev/paper-plane";
import { describe, expect, it, jest } from "@jest/globals";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import { apiEvent, jsonBody } from "../api-event";
import { isObject } from "../guards";
import type { StoredEntry } from "./paper-plane-entries";
import { createInMemoryEntriesStore } from "./paper-plane-entries-memory";
import { createPaperPlaneHandler } from "./paper-plane-handler";
import type { OriginCheck } from "./paper-plane-origin";
import { createInMemoryRateLimiter } from "./paper-plane-rate-limiter-memory";

const PLAYER_ID = "3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b";
const ENTRY_ID = "9d3c4b2a-1e5f-4a6b-8c7d-0e1f2a3b4c5d";
const SERVER_VERSION = 2;

/** The secret CloudFront sends as the `X-Origin-Verify` origin header. */
const ORIGIN_SECRET = "cloudfront-origin-secret";

// A rectangular half-wing: 100 mm out from the body, 80 mm chord.
const validDesign = {
  wing: [
    { x: 0, y: 100 },
    { x: 100, y: 100 },
    { x: 100, y: 180 },
    { x: 0, y: 180 },
  ],
  noseFolds: 2,
  elevatorBend: 2,
  wingtipFold: 0,
};

const validThrow = { angle: 10, power: 60, releaseHeight: 140 };

const silhouette = deriveSilhouette(validDesign);

/** The fields an Entry keeps private: none may appear in a read response. */
const PRIVATE_FIELDS = [
  "playerId",
  "design",
  "noseFolds",
  "elevatorBend",
  "wingtipFold",
  "throw",
  "angle",
  "power",
  "releaseHeight",
];

// 2026-01-01T00:00:00Z, the start of a rate-limit window.
const START = Date.UTC(2026, 0, 1);

/** A stored Entry for player `n`, private fields and all. */
const storedEntry = (
  n: number,
  distance: number,
  overrides: Partial<StoredEntry> = {},
): StoredEntry => {
  const suffix = String(n).padStart(12, "0");
  return {
    playerId: `00000000-0000-4000-8000-${suffix}`,
    entryId: `eeeeeeee-0000-4000-8000-${suffix}`,
    board: "all",
    displayName: `Pilot ${n}`,
    design: validDesign,
    throw: validThrow,
    distance,
    silhouette,
    simulationVersion: SERVER_VERSION,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
};

/** A handler on the in-memory adapters, trusting only requests that carry the origin secret. */
const setup = (entries: StoredEntry[] = []) => {
  const store = createInMemoryEntriesStore({ entries, newEntryId: () => ENTRY_ID });
  const isFromCloudFront: OriginCheck = (headers) =>
    Promise.resolve(headers?.["x-origin-verify"] === ORIGIN_SECRET);
  const clock = { now: START };
  const handler = createPaperPlaneHandler({
    entries: store,
    limiter: createInMemoryRateLimiter(),
    isFromCloudFront,
    clock: () => new Date(clock.now),
  });
  return { handler, store, clock };
};

const submitEvent = (body: unknown): APIGatewayProxyEventV2 => {
  return apiEvent({ routeKey: "POST /paper-plane/submissions", body });
};

const submission = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  return {
    playerId: PLAYER_ID,
    displayName: "Ace Pilot",
    design: validDesign,
    throw: validThrow,
    simulationVersion: SERVER_VERSION,
    ...overrides,
  };
};

const renameEvent = (
  playerId: string,
  body: unknown,
  headers: Record<string, string> = {},
): APIGatewayProxyEventV2 => {
  return apiEvent({
    routeKey: "PUT /paper-plane/players/{playerId}/name",
    pathParameters: { playerId },
    headers,
    body,
  });
};

const bodyOf = (result: APIGatewayProxyStructuredResultV2): Record<string, unknown> => {
  const body = jsonBody(result);
  if (!isObject(body)) throw new Error("The response body is not a JSON object");
  return body;
};

/** A Leaderboard page's Entries, each a JSON object, and its cursor as sent. */
const pageOf = (result: APIGatewayProxyStructuredResultV2) => {
  const { entries, nextCursor } = bodyOf(result);
  if (!Array.isArray(entries) || !entries.every(isObject))
    throw new Error("The page has no list of Entries");
  return { entries, nextCursor };
};

const flown = simulateFlight(validDesign, validThrow, CALM_CONDITIONS).distance;

describe("Paper Plane Lambda handler", () => {
  describe("POST /paper-plane/submissions", () => {
    it("rejects a submission from another simulation version with a distinct please-reload error", async () => {
      const { handler, store } = setup();

      const result = await handler(
        submitEvent(submission({ simulationVersion: SERVER_VERSION + 1 })),
      );

      expect(result.statusCode).toBe(409);
      expect(bodyOf(result)).toEqual({
        error: "version-mismatch",
        message: "Paper Plane has been updated. Please reload to keep playing.",
      });
      expect(store.entries.size).toBe(0);
    });

    it("rejects an invalid design with every reason core gives", async () => {
      const { handler, store } = setup();
      const overBudget = {
        ...validDesign,
        wing: [
          { x: 0, y: 0 },
          { x: 105, y: 0 },
          { x: 105, y: 297 },
          { x: 0, y: 297 },
        ],
        noseFolds: 9,
      };

      const result = await handler(submitEvent(submission({ design: overBudget })));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result)).toEqual({
        error: "invalid-design",
        message: "This plane cannot be flown.",
        reasons: [{ code: "out-of-range", field: "noseFolds" }, { code: "over-budget" }],
      });
      expect(store.entries.size).toBe(0);
    });

    it.each([
      ["too-short", "  ab  ", "Names must be at least 3 characters."],
      ["too-long", "abcdefghijklmnopq", "Names must be at most 16 characters."],
      [
        "invalid-characters",
        "Ace!",
        "Names may only use letters, numbers, spaces, hyphens and underscores.",
      ],
      [
        "invalid-characters",
        "Pilot<script>",
        "Names may only use letters, numbers, spaces, hyphens and underscores.",
      ],
      // Cyrillic а and с look like Latin a and c, and would dodge the block list
      [
        "invalid-characters",
        "big саt shіt",
        "Names may only use letters, numbers, spaces, hyphens and underscores.",
      ],
      ["blocked", "Big Shit", "That name is not allowed."],
      ["blocked", "f_u-c k", "That name is not allowed."],
      ["missing", undefined, "Choose a display name."],
    ])("rejects a %s name (%p) with a clear message", async (reason, displayName, message) => {
      const { handler, store } = setup();

      const result = await handler(submitEvent(submission({ displayName })));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result)).toEqual({ error: "invalid-name", reason, message });
      expect(store.entries.size).toBe(0);
    });

    it.each([[50], [140], [220]])(
      "accepts a release height of %i cm and stores only the throw fields",
      async (releaseHeight) => {
        const { handler, store } = setup();

        const result = await handler(
          submitEvent(submission({ throw: { ...validThrow, releaseHeight, spin: 3 } })),
        );

        expect(result.statusCode).toBe(200);
        expect(store.entries.get(PLAYER_ID)?.throw).toEqual({
          angle: 10,
          power: 60,
          releaseHeight,
        });
      },
    );

    it("stores a different distance for the same design and angle thrown from different heights", async () => {
      const { handler, store } = setup();
      const heights = [50, 140, 220];

      for (const [n, releaseHeight] of heights.entries()) {
        await handler(
          submitEvent(
            submission({
              playerId: storedEntry(n, 0).playerId,
              throw: { ...validThrow, releaseHeight },
            }),
          ),
        );
      }

      const stored = heights.map((_, n) => {
        const entry = store.entries.get(storedEntry(n, 0).playerId);
        if (!entry) throw new Error(`Throw ${n} stored no Entry`);
        return entry.distance;
      });
      expect(new Set(stored).size).toBe(3);
      // A shoulder-height release flies further than a crouch.
      expect(stored[1]).toBeGreaterThan(stored[0]);
    });

    it("stores a first throw using the distance it simulates itself, ignoring any distance the client claims", async () => {
      const further = [1, 2, 3, 4].map((n) => storedEntry(n, flown + n));
      const { handler, store } = setup(further);

      const result = await handler(
        submitEvent(submission({ distance: 9999, displayName: "  Ace Pilot " })),
      );

      expect(result.statusCode).toBe(200);
      expect(flown).toBeGreaterThan(0);
      expect(bodyOf(result)).toEqual({ distance: flown, newBest: true, rank: 5 });
      expect(store.entries.get(PLAYER_ID)).toMatchObject({
        entryId: ENTRY_ID,
        displayName: "Ace Pilot",
        design: validDesign,
        throw: validThrow,
        distance: flown,
        silhouette,
        simulationVersion: SERVER_VERSION,
        createdAt: new Date(START).toISOString(),
      });
    });

    it.each([
      ["shorter", 500],
      ["equal", flown],
    ])(
      "returns the stored Best for a %s throw and leaves the Entry unchanged",
      async (_label, bestDistance) => {
        const best = storedEntry(0, bestDistance, {
          playerId: PLAYER_ID,
          displayName: "Old Name",
          throw: { ...validThrow, angle: 20 },
        });
        const { handler, store } = setup([
          best,
          storedEntry(1, bestDistance + 1),
          storedEntry(2, bestDistance + 2),
        ]);

        const result = await handler(submitEvent(submission({ displayName: "New Name" })));

        expect(result.statusCode).toBe(200);
        expect(bodyOf(result)).toEqual({ distance: flown, newBest: false, rank: 3 });
        expect(store.entries.get(PLAYER_ID)).toEqual(best);
      },
    );

    it("rescores a stored Best from older physics before judging a submission against it", async () => {
      // Under the old physics this throw went 500 m; under today's it falls far short.
      const weakThrow = { angle: 0, power: 10, releaseHeight: 60 };
      expect(simulateFlight(validDesign, weakThrow, CALM_CONDITIONS).distance).toBeLessThan(flown);
      const { handler, store } = setup([
        storedEntry(0, 500, {
          playerId: PLAYER_ID,
          throw: weakThrow,
          simulationVersion: SERVER_VERSION - 1,
        }),
      ]);

      const result = await handler(submitEvent(submission()));

      expect(bodyOf(result)).toMatchObject({ distance: flown, newBest: true });
      expect(store.entries.get(PLAYER_ID)).toMatchObject({
        distance: flown,
        throw: validThrow,
        simulationVersion: SERVER_VERSION,
      });
    });

    it("accepts a name that only contains a blocked word inside an ordinary word", async () => {
      const { handler } = setup();

      const result = await handler(submitEvent(submission({ displayName: "Scunthorpe" })));

      expect(result.statusCode).toBe(200);
    });

    it.each([
      ["an angle off the half-degree grid", { ...validThrow, angle: 10.25 }],
      ["an angle above 60°", { ...validThrow, angle: 60.5 }],
      ["an angle below -30°", { ...validThrow, angle: -30.5 }],
      ["a fractional power", { ...validThrow, power: 60.5 }],
      ["a power above 100%", { ...validThrow, power: 101 }],
      ["a missing release height", { angle: 10, power: 60 }],
      ["a fractional release height", { ...validThrow, releaseHeight: 140.5 }],
      ["a release height below 50 cm", { ...validThrow, releaseHeight: 49 }],
      ["a release height above 220 cm", { ...validThrow, releaseHeight: 221 }],
      ["a release height that is not a number", { ...validThrow, releaseHeight: "140" }],
      ["a missing throw", undefined],
    ])("rejects %s", async (_label, thrown) => {
      const { handler, store } = setup();

      const result = await handler(submitEvent(submission({ throw: thrown })));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result)).toEqual({
        error: "invalid-throw",
        message:
          "Throws need an angle from -30° to 60° in 0.5° steps, a power from 0 to 100 in 1% steps " +
          "and a release height from 50 to 220 cm in whole centimetres.",
      });
      expect(store.entries.size).toBe(0);
    });

    it.each([["not-a-uuid"], [undefined], [42]])(
      "rejects a malformed player ID (%p)",
      async (playerId) => {
        const { handler } = setup();

        const result = await handler(submitEvent(submission({ playerId })));

        expect(result.statusCode).toBe(400);
        expect(bodyOf(result).error).toBe("invalid-player");
      },
    );

    it("rejects a body that is not JSON", async () => {
      const { handler } = setup();

      const result = await handler(submitEvent("{not json"));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result).error).toBe("invalid-request");
    });

    it("rejects a missing body as an invalid request, not a version mismatch", async () => {
      const { handler } = setup();

      const result = await handler(submitEvent(undefined));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result)).toEqual({
        error: "invalid-request",
        message: "Request body must be a JSON object.",
      });
    });

    it("logs and reports an internal error when the store fails", async () => {
      const { handler, store } = setup();
      const failure = new Error("boom");
      jest.spyOn(store, "putIfBest").mockRejectedValue(failure);
      const logged = jest.spyOn(console, "error").mockImplementation(() => {});

      const result = await handler(submitEvent(submission()));

      expect(result.statusCode).toBe(500);
      expect(bodyOf(result)).toEqual({ error: "internal", message: "Internal server error" });
      expect(logged).toHaveBeenCalledWith(expect.anything(), failure);
      logged.mockRestore();
    });

    it("rejects a design that is not an object", async () => {
      const { handler } = setup();

      const result = await handler(submitEvent(submission({ design: "paper" })));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result).error).toBe("invalid-design");
    });
  });

  describe("PUT /paper-plane/players/{playerId}/name", () => {
    it("renames the player's Entry to the trimmed name", async () => {
      const { handler, store, clock } = setup([storedEntry(0, 50, { playerId: PLAYER_ID })]);
      clock.now = START + 5_000;

      const result = await handler(renameEvent(PLAYER_ID, { displayName: "  Captain Fold " }));

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({ displayName: "Captain Fold" });
      expect(store.entries.get(PLAYER_ID)).toMatchObject({
        displayName: "Captain Fold",
        updatedAt: new Date(START + 5_000).toISOString(),
      });
    });

    it.each([
      ["too-short", "ab"],
      ["too-long", "abcdefghijklmnopq"],
      ["invalid-characters", "Ace!"],
      ["blocked", "sh1t pilot"],
    ])("rejects a %s name under the same rules as submit", async (reason, displayName) => {
      const entry = storedEntry(0, 50, { playerId: PLAYER_ID });
      const { handler, store } = setup([entry]);

      const result = await handler(renameEvent(PLAYER_ID, { displayName }));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result)).toMatchObject({ error: "invalid-name", reason });
      expect(store.entries.get(PLAYER_ID)).toEqual(entry);
    });

    it("returns 404 and creates nothing when the player has no Entry yet", async () => {
      const { handler, store } = setup();

      const result = await handler(renameEvent(PLAYER_ID, { displayName: "Captain Fold" }));

      expect(result.statusCode).toBe(404);
      expect(bodyOf(result).error).toBe("no-entry");
      expect(store.entries.size).toBe(0);
    });

    it("rejects a malformed player ID", async () => {
      const { handler } = setup();

      const result = await handler(renameEvent("nope", { displayName: "Captain Fold" }));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result).error).toBe("invalid-player");
    });

    it("rejects a missing body as an invalid request", async () => {
      const { handler } = setup([storedEntry(0, 42.5, { playerId: PLAYER_ID })]);

      const result = await handler(renameEvent(PLAYER_ID, undefined));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result)).toEqual({
        error: "invalid-request",
        message: "Request body must be a JSON object.",
      });
    });
  });

  describe("GET /paper-plane/players/{playerId}", () => {
    const entryEvent = (playerId: string): APIGatewayProxyEventV2 => {
      return apiEvent({
        routeKey: "GET /paper-plane/players/{playerId}",
        pathParameters: { playerId },
      });
    };

    it("returns the Entry and its Rank, never the raw design or throw", async () => {
      const further = Array.from({ length: 11 }, (_, i) => storedEntry(i + 1, 50 + i));
      const { handler } = setup([
        ...further,
        storedEntry(0, 42.5, { playerId: PLAYER_ID, entryId: ENTRY_ID, displayName: "Ace Pilot" }),
      ]);

      const result = await handler(entryEvent(PLAYER_ID));

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({
        entryId: ENTRY_ID,
        rank: 12,
        displayName: "Ace Pilot",
        distance: 42.5,
        silhouette,
      });
      for (const field of [...PRIVATE_FIELDS, PLAYER_ID]) {
        expect(result.body).not.toContain(field);
      }
    });

    it("returns 404 when the player has no Entry", async () => {
      const { handler } = setup();

      const result = await handler(entryEvent(PLAYER_ID));

      expect(result.statusCode).toBe(404);
      expect(bodyOf(result).error).toBe("no-entry");
    });

    it("rejects a malformed player ID without reading the store", async () => {
      const { handler, store } = setup();
      const getEntry = jest.spyOn(store, "getEntry");

      const result = await handler(entryEvent("nope"));

      expect(result.statusCode).toBe(400);
      expect(getEntry).not.toHaveBeenCalled();
    });
  });

  describe("GET /paper-plane/entries", () => {
    const listEvent = (cursor?: string): APIGatewayProxyEventV2 => {
      return apiEvent({
        routeKey: "GET /paper-plane/entries",
        queryStringParameters: cursor === undefined ? undefined : { cursor },
      });
    };

    const walk = async (
      handler: ReturnType<typeof setup>["handler"],
    ): Promise<Record<string, unknown>[]> => {
      const seen: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        // A cursor that never advances would loop forever.
        expect(++pages).toBeLessThanOrEqual(10);
        const result = await handler(listEvent(cursor));
        expect(result.statusCode).toBe(200);
        const { entries, nextCursor } = pageOf(result);
        expect(entries.length).toBeLessThanOrEqual(10);
        seen.push(...entries);
        cursor = typeof nextCursor === "string" ? nextCursor : undefined;
      } while (cursor);
      return seen;
    };

    it("returns the top 10 Entries in distance order with Ranks and a cursor for the next page, never private fields", async () => {
      const entries = Array.from({ length: 11 }, (_, i) => storedEntry(i + 1, 100 - i));
      const { handler } = setup(entries);

      const result = await handler(listEvent());

      expect(result.statusCode).toBe(200);
      const body = pageOf(result);
      expect(body.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(body.entries[0]).toEqual({
        entryId: entries[0].entryId,
        rank: 1,
        displayName: "Pilot 1",
        distance: 100,
        silhouette,
      });
      expect(typeof body.nextCursor).toBe("string");
      for (const field of [...PRIVATE_FIELDS, entries[0].playerId]) {
        expect(result.body).not.toContain(field);
      }
    });

    it("walks the whole board by following cursors, without gaps or duplicates, ties sharing a Rank across pages", async () => {
      const distances = [
        100, 99, 98, 97, 96, 95, 94, 93, 90, 90, 90, 90, 80, 79, 78, 77, 76, 75, 75, 74, 73, 72, 71,
        70, 60,
      ];
      const { handler } = setup(distances.map((distance, i) => storedEntry(i + 1, distance)));

      const seen = await walk(handler);

      expect(new Set(seen.map((e) => e.entryId)).size).toBe(25);
      expect(seen.map((e) => e.distance)).toEqual(distances);
      expect(seen.map((e) => e.rank)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 9, 13, 14, 15, 16, 17, 18, 18, 20, 21, 22, 23, 24, 25,
      ]);
    });

    it("gives no cursor on the last page, even when it is exactly full", async () => {
      const { handler } = setup(Array.from({ length: 10 }, (_, i) => storedEntry(i + 1, 50 - i)));

      const body = bodyOf(await handler(listEvent()));

      expect(body.entries).toHaveLength(10);
      expect(body).not.toHaveProperty("nextCursor");
    });

    it("returns an empty board", async () => {
      const { handler } = setup();

      const result = await handler(listEvent());

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({ entries: [] });
    });

    it.each([
      ["not base64 JSON", "!!!"],
      ["the wrong shape", Buffer.from(JSON.stringify({ d: "far", e: 3 })).toString("base64url")],
      [
        "an Entry no longer on the board",
        Buffer.from(JSON.stringify({ d: 50, e: ENTRY_ID })).toString("base64url"),
      ],
    ])("rejects a cursor that is %s", async (_label, cursor) => {
      const { handler } = setup([storedEntry(1, 50)]);

      const result = await handler(listEvent(cursor));

      expect(result.statusCode).toBe(400);
      expect(bodyOf(result).error).toBe("invalid-cursor");
    });
  });

  describe("GET /paper-plane/entries/{entryId}/replay", () => {
    const replayEvent = (entryId: string): APIGatewayProxyEventV2 => {
      return apiEvent({
        routeKey: "GET /paper-plane/entries/{entryId}/replay",
        pathParameters: { entryId },
      });
    };

    it("flies the stored design and throw again and returns the flight path and silhouette, never the design or throw", async () => {
      const flight = simulateFlight(validDesign, validThrow, CALM_CONDITIONS);
      const { handler } = setup([
        storedEntry(0, flight.distance, {
          playerId: PLAYER_ID,
          entryId: ENTRY_ID,
          displayName: "Ace Pilot",
        }),
      ]);

      const result = await handler(replayEvent(ENTRY_ID));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result);
      expect(body).toEqual({
        entryId: ENTRY_ID,
        displayName: "Ace Pilot",
        distance: flight.distance,
        silhouette,
        flightPath: flight.path,
      });
      expect(flight.path.length).toBeGreaterThan(30);
      expect(flight.path[0]).toMatchObject({ t: 0, x: 0 });
      for (const field of [...PRIVATE_FIELDS, PLAYER_ID]) {
        expect(result.body).not.toContain(field);
      }
    });

    it("returns 404 for an unknown Entry", async () => {
      const { handler } = setup([storedEntry(1, 50)]);

      const result = await handler(replayEvent(ENTRY_ID));

      expect(result.statusCode).toBe(404);
      expect(bodyOf(result).error).toBe("no-entry");
    });

    it.each([["not-a-uuid"], ["a".repeat(32)]])(
      "returns 404 for a malformed Entry ID (%p) without reading the store",
      async (entryId) => {
        const { handler, store } = setup();
        const playerIdOfEntry = jest.spyOn(store, "playerIdOfEntry");

        const result = await handler(replayEvent(entryId));

        expect(result.statusCode).toBe(404);
        expect(playerIdOfEntry).not.toHaveBeenCalled();
      },
    );
  });

  describe("rate limiting", () => {
    const PLAYER_LIMIT = 20;
    const OTHER_PLAYER_ID = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
    const IP_LIMIT = 60;

    /** A distinct player for each n, so only the IP limit can bite. */
    const playerNumber = (n: number) => storedEntry(n, 0).playerId;

    /** The headers CloudFront adds for the viewer at `address` (ip:port). */
    const throughCloudFront = (address: string) => ({
      "cloudfront-viewer-address": address,
      "x-origin-verify": ORIGIN_SECRET,
    });

    /** A submission as CloudFront passes it on, from the viewer at `address` (ip:port). */
    const submitFrom = (address: string, playerId: string): APIGatewayProxyEventV2 => {
      return { ...submitEvent(submission({ playerId })), headers: throughCloudFront(address) };
    };

    /** A submission sent straight to the API from `sourceIp`, with whatever headers it chose. */
    const submitDirect = (
      sourceIp: string,
      playerId: string,
      headers: Record<string, string> = {},
    ): APIGatewayProxyEventV2 => {
      const event = submitEvent(submission({ playerId }));
      return {
        ...event,
        headers,
        requestContext: {
          ...event.requestContext,
          http: { ...event.requestContext.http, sourceIp },
        },
      };
    };

    it("turns a player away with a 429 once they pass their submissions for the minute", async () => {
      const { handler, store } = setup();
      const putIfBest = jest.spyOn(store, "putIfBest");

      for (let i = 0; i < PLAYER_LIMIT; i++) {
        expect((await handler(submitEvent(submission()))).statusCode).toBe(200);
      }
      const result = await handler(submitEvent(submission()));

      expect(result.statusCode).toBe(429);
      expect(result.headers).toMatchObject({ "Retry-After": "60" });
      expect(bodyOf(result)).toEqual({
        error: "rate-limited",
        message: "Too many requests. Wait a minute and try again.",
      });
      // Nothing past the limit is flown or stored.
      expect(putIfBest).toHaveBeenCalledTimes(PLAYER_LIMIT);
    });

    it("lets a limited player submit again once the minute is over", async () => {
      const { handler, clock } = setup();
      for (let i = 0; i < PLAYER_LIMIT; i++) await handler(submitEvent(submission()));

      clock.now = START + 45_000;
      const limited = await handler(submitEvent(submission()));
      clock.now = START + 60_000;
      const result = await handler(submitEvent(submission()));

      expect(limited.statusCode).toBe(429);
      expect(limited.headers).toMatchObject({ "Retry-After": "15" });
      expect(result.statusCode).toBe(200);
    });

    it.each([
      ["IPv4", "203.0.113.7", "203.0.113.99"],
      ["IPv6", "2001:db8::7", "2001:db8::99"],
      ["bracketed IPv6", "[2001:db8::7]", "[2001:db8::99]"],
    ])(
      "turns an %s address away once it passes its submissions for the minute, whichever players send them",
      async (_label, ip, otherIp) => {
        const { handler, clock } = setup();

        for (let n = 0; n < IP_LIMIT; n++) {
          // Each connection has its own port; the limit is on the address.
          expect(
            (await handler(submitFrom(`${ip}:${40000 + n}`, playerNumber(n)))).statusCode,
          ).toBe(200);
        }
        const limited = await handler(submitFrom(`${ip}:50000`, playerNumber(IP_LIMIT)));
        const otherAddress = await handler(submitFrom(`${otherIp}:50000`, playerNumber(IP_LIMIT)));
        clock.now = START + 60_000;
        const nextMinute = await handler(submitFrom(`${ip}:50001`, playerNumber(IP_LIMIT)));

        expect(limited.statusCode).toBe(429);
        expect(bodyOf(limited).error).toBe("rate-limited");
        expect(otherAddress.statusCode).toBe(200);
        expect(nextMinute.statusCode).toBe(200);
      },
    );

    it("limits by the connecting address when there is no CloudFront viewer address", async () => {
      const { handler } = setup();

      for (let n = 0; n < IP_LIMIT; n++)
        await handler(submitDirect("198.51.100.4", playerNumber(n)));
      const result = await handler(submitDirect("198.51.100.4", playerNumber(IP_LIMIT)));

      expect(result.statusCode).toBe(429);
    });

    it.each([
      ["no origin header", {}],
      ["the wrong origin header", { "x-origin-verify": "guessed-secret" }],
    ])(
      "ignores a viewer address sent straight to the API with %s, and limits by the connecting address",
      async (_label, origin) => {
        const { handler } = setup();
        // A fresh forged viewer address on every request.
        const forged = (n: number) =>
          submitDirect("198.51.100.4", playerNumber(n), {
            "cloudfront-viewer-address": `203.0.113.${n % 250}:${40000 + n}`,
            ...origin,
          });

        for (let n = 0; n < IP_LIMIT; n++) expect((await handler(forged(n))).statusCode).toBe(200);
        const result = await handler(forged(IP_LIMIT));

        expect(result.statusCode).toBe(429);
      },
    );

    it("counts renames and submissions against the same player limit", async () => {
      const { handler } = setup();
      for (let i = 0; i < PLAYER_LIMIT / 2; i++) {
        await handler(submitEvent(submission()));
        expect(
          (
            await handler(
              renameEvent(
                PLAYER_ID,
                { displayName: "Captain Fold" },
                throughCloudFront(`203.0.113.7:${40000 + i}`),
              ),
            )
          ).statusCode,
        ).toBe(200);
      }

      const rename = await handler(
        renameEvent(
          PLAYER_ID,
          { displayName: "Captain Fold" },
          throughCloudFront("203.0.113.7:50000"),
        ),
      );
      const submit = await handler(submitEvent(submission()));

      expect(rename.statusCode).toBe(429);
      expect(submit.statusCode).toBe(429);
      expect(bodyOf(rename).error).toBe("rate-limited");
    });

    it("turns renames away once an address passes its limit", async () => {
      const { handler, store } = setup();
      const rename = jest.spyOn(store, "rename");
      for (let n = 0; n < IP_LIMIT; n++) {
        await handler(
          renameEvent(
            playerNumber(n),
            { displayName: "Captain Fold" },
            throughCloudFront(`203.0.113.7:${40000 + n}`),
          ),
        );
      }

      const result = await handler(
        renameEvent(
          playerNumber(IP_LIMIT),
          { displayName: "Captain Fold" },
          throughCloudFront("203.0.113.7:50000"),
        ),
      );

      expect(result.statusCode).toBe(429);
      expect(rename).toHaveBeenCalledTimes(IP_LIMIT);
    });

    it("limits each player separately", async () => {
      const { handler } = setup();
      for (let i = 0; i < PLAYER_LIMIT; i++) await handler(submitEvent(submission()));

      const result = await handler(submitEvent(submission({ playerId: OTHER_PLAYER_ID })));

      expect(result.statusCode).toBe(200);
    });
  });

  it("returns 404 for an unknown route", async () => {
    const { handler } = setup();

    const result = await handler(apiEvent({ routeKey: "GET /paper-plane/nowhere" }));

    expect(result.statusCode).toBe(404);
  });
});
