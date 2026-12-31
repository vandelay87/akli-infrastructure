import { describe, expect, it, jest } from "@jest/globals";

import { apiEvent, jsonBody } from "./api-event";
import { createHttpHandler, error, hasGroup, json } from "./http-handler";

describe("createHttpHandler", () => {
  it("sends each request to the route for its route key", async () => {
    const handler = createHttpHandler({
      "GET /things": { run: () => Promise.resolve(json(200, { route: "list" })) },
      "GET /things/{id}": {
        run: ({ event }) =>
          Promise.resolve(json(200, { route: "one", id: event.pathParameters?.id })),
      },
    });

    const result = await handler(
      apiEvent({ routeKey: "GET /things/{id}", pathParameters: { id: "7" } }),
    );

    expect(result.statusCode).toBe(200);
    expect(result.headers).toEqual({ "Content-Type": "application/json" });
    expect(jsonBody(result)).toEqual({ route: "one", id: "7" });
  });

  it("returns 404 not-found for a route key it has no route for", async () => {
    const handler = createHttpHandler({
      "GET /things": { run: () => Promise.resolve(json(200, {})) },
    });

    const result = await handler(apiEvent({ routeKey: "GET /elsewhere" }));

    expect(result.statusCode).toBe(404);
    expect(jsonBody(result)).toEqual({
      error: "not-found",
      message: "There is no route for this request.",
    });
  });

  describe("body", () => {
    const echo = createHttpHandler({
      "POST /echo": { run: ({ body }) => Promise.resolve(json(200, body)) },
      "POST /required": { body: "required", run: ({ body }) => Promise.resolve(json(200, body)) },
    });
    const invalidRequest = {
      error: "invalid-request",
      message: "Request body must be a JSON object.",
    };

    it("passes the parsed JSON object to the route", async () => {
      const result = await echo(apiEvent({ routeKey: "POST /echo", body: { name: "Ace" } }));

      expect(jsonBody(result)).toEqual({ name: "Ace" });
    });

    it("decodes a base64-encoded body", async () => {
      const event = {
        ...apiEvent({
          routeKey: "POST /echo",
          body: Buffer.from('{"name":"Ace"}').toString("base64"),
        }),
        isBase64Encoded: true,
      };

      const result = await echo(event);

      expect(jsonBody(result)).toEqual({ name: "Ace" });
    });

    it.each([["{not json"], ["[1, 2]"], ['"text"'], ["null"], ["42"]])(
      "returns 400 invalid-request for a body that is not a JSON object (%s)",
      async (body) => {
        const result = await echo(apiEvent({ routeKey: "POST /echo", body }));

        expect(result.statusCode).toBe(400);
        expect(jsonBody(result)).toEqual(invalidRequest);
      },
    );

    it("passes an empty object when the body is missing", async () => {
      const result = await echo(apiEvent({ routeKey: "POST /echo" }));

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({});
    });

    it("returns 400 invalid-request for a missing body on a route that requires one", async () => {
      const result = await echo(apiEvent({ routeKey: "POST /required" }));

      expect(result.statusCode).toBe(400);
      expect(jsonBody(result)).toEqual(invalidRequest);
    });

    it("passes the body on a route that requires one", async () => {
      const result = await echo(apiEvent({ routeKey: "POST /required", body: { name: "Ace" } }));

      expect(jsonBody(result)).toEqual({ name: "Ace" });
    });
  });

  describe("claims", () => {
    const whoAmI = createHttpHandler({
      "GET /me": { auth: true, run: ({ claims }) => Promise.resolve(json(200, claims)) },
    });

    it("passes the authorizer claims to an auth route, with groups as a list", async () => {
      const event = apiEvent({
        routeKey: "GET /me",
        claims: {
          sub: "user-1",
          email: "ace@example.com",
          name: "Ace",
          groups: ["admin", "contributor"],
        },
      });
      expect(event.requestContext).toMatchObject({
        authorizer: { jwt: { claims: { "cognito:groups": "[admin contributor]" } } },
      });

      const result = await whoAmI(event);

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({
        sub: "user-1",
        email: "ace@example.com",
        name: "Ace",
        groups: ["admin", "contributor"],
      });
    });

    it("gives an empty group list for an empty groups claim", async () => {
      const result = await whoAmI(
        apiEvent({ routeKey: "GET /me", claims: { sub: "user-1", groups: [] } }),
      );

      expect(jsonBody(result)).toEqual({ sub: "user-1", groups: [] });
    });

    it("gives an empty group list when there is no groups claim", async () => {
      const result = await whoAmI(apiEvent({ routeKey: "GET /me", claims: { sub: "user-1" } }));

      expect(jsonBody(result)).toEqual({ sub: "user-1", groups: [] });
    });

    it("returns 401 unauthenticated on an auth route with no claims", async () => {
      const result = await whoAmI(apiEvent({ routeKey: "GET /me" }));

      expect(result.statusCode).toBe(401);
      expect(jsonBody(result)).toEqual({
        error: "unauthenticated",
        message: "Sign in to make this request.",
      });
    });

    it("tells whether the claims carry a group", () => {
      const claims = { sub: "user-1", groups: ["contributor"] };

      expect(hasGroup(claims, "contributor")).toBe(true);
      expect(hasGroup(claims, "admin")).toBe(false);
    });
  });

  it("sends only the error codes the spec lists", () => {
    // @ts-expect-error: slug_locked is not an error code
    const result = error(409, "slug_locked", "This slug is locked.");

    expect(jsonBody(result)).toEqual({ error: "slug_locked", message: "This slug is locked." });
  });

  it("logs anything a route throws and returns 500 internal", async () => {
    const failure = new Error("boom");
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    const handler = createHttpHandler({
      "GET /things": { run: () => Promise.reject(failure) },
    });

    const result = await handler(apiEvent({ routeKey: "GET /things" }));

    expect(result.statusCode).toBe(500);
    expect(jsonBody(result)).toEqual({ error: "internal", message: "Internal server error" });
    expect(logged).toHaveBeenCalledWith(expect.anything(), failure);
    logged.mockRestore();
  });
});
