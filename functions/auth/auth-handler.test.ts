import {
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mockClient } from "aws-sdk-client-mock";

import { apiEvent, jsonBody } from "../api-event";
import { handler } from "./auth-handler";

const cognitoMock = mockClient(CognitoIdentityProviderClient);

const USER = { sub: "user-1", email: "user@example.com" };

const notAuthorized = (): Error => {
  const failure = new Error("Incorrect username or password.");
  failure.name = "NotAuthorizedException";
  return failure;
};

const login = (password: string) =>
  apiEvent({ routeKey: "POST /auth/login", body: { email: "user@example.com", password } });

const changePassword = (
  headers: Record<string, string> = { authorization: "Bearer mock-access-token" },
  body: unknown = { previousPassword: "OldP@ss1!", proposedPassword: "NewP@ss2!" },
) => apiEvent({ routeKey: "POST /auth/change-password", claims: USER, headers, body });

describe("Auth Lambda handler", () => {
  beforeEach(() => {
    cognitoMock.reset();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("POST /auth/login", () => {
    it("returns 200 with accessToken, idToken, and refreshToken", async () => {
      cognitoMock.on(InitiateAuthCommand).resolves({
        AuthenticationResult: {
          AccessToken: "mock-access-token",
          IdToken: "mock-id-token",
          RefreshToken: "mock-refresh-token",
        },
      });

      const result = await handler(login("P@ssw0rd!"));

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({
        accessToken: "mock-access-token",
        idToken: "mock-id-token",
        refreshToken: "mock-refresh-token",
      });
    });

    it("returns 401 invalid-credentials when Cognito rejects the credentials", async () => {
      cognitoMock.on(InitiateAuthCommand).rejects(notAuthorized());

      const result = await handler(login("wrong-password"));

      expect(result.statusCode).toBe(401);
      expect(jsonBody(result)).toEqual({
        error: "invalid-credentials",
        message: expect.any(String),
      });
    });

    it("returns 200 with challengeName and session when NEW_PASSWORD_REQUIRED", async () => {
      cognitoMock
        .on(InitiateAuthCommand)
        .resolves({ ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "mock-session-token" });

      const result = await handler(login("TempPass1!"));

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({
        challengeName: "NEW_PASSWORD_REQUIRED",
        session: "mock-session-token",
      });
    });

    it("returns 400 missing-fields naming each missing field", async () => {
      const result = await handler(
        apiEvent({ routeKey: "POST /auth/login", body: { email: "user@example.com" } }),
      );

      expect(result.statusCode).toBe(400);
      expect(jsonBody(result)).toEqual({
        error: "missing-fields",
        message: expect.any(String),
        fields: ["password"],
      });
    });

    it("returns 500 internal when Cognito sends neither tokens nor a challenge", async () => {
      cognitoMock.on(InitiateAuthCommand).resolves({});

      const result = await handler(login("P@ssw0rd!"));

      expect(result.statusCode).toBe(500);
      expect(jsonBody(result)).toEqual({ error: "internal", message: expect.any(String) });
    });
  });

  describe("POST /auth/confirm-new-password", () => {
    it("returns 200 with tokens after successful challenge response", async () => {
      cognitoMock.on(RespondToAuthChallengeCommand).resolves({
        AuthenticationResult: {
          AccessToken: "mock-access-token",
          IdToken: "mock-id-token",
          RefreshToken: "mock-refresh-token",
        },
      });

      const result = await handler(
        apiEvent({
          routeKey: "POST /auth/confirm-new-password",
          body: {
            email: "user@example.com",
            newPassword: "NewP@ss1!",
            session: "mock-session-token",
          },
        }),
      );

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({
        accessToken: "mock-access-token",
        idToken: "mock-id-token",
        refreshToken: "mock-refresh-token",
      });
    });

    it("returns 400 missing-fields naming each missing field", async () => {
      const result = await handler(
        apiEvent({
          routeKey: "POST /auth/confirm-new-password",
          body: { email: "user@example.com" },
        }),
      );

      expect(result.statusCode).toBe(400);
      expect(jsonBody(result)).toEqual({
        error: "missing-fields",
        message: expect.any(String),
        fields: ["newPassword", "session"],
      });
    });
  });

  describe("POST /auth/refresh", () => {
    it("returns 200 with new accessToken and idToken", async () => {
      cognitoMock.on(InitiateAuthCommand).resolves({
        AuthenticationResult: {
          AccessToken: "mock-new-access-token",
          IdToken: "mock-new-id-token",
        },
      });

      const result = await handler(
        apiEvent({ routeKey: "POST /auth/refresh", body: { refreshToken: "mock-refresh-token" } }),
      );

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({
        accessToken: "mock-new-access-token",
        idToken: "mock-new-id-token",
      });
    });

    it("returns 401 invalid-credentials when Cognito rejects the refresh token", async () => {
      cognitoMock.on(InitiateAuthCommand).rejects(notAuthorized());

      const result = await handler(
        apiEvent({
          routeKey: "POST /auth/refresh",
          body: { refreshToken: "expired-refresh-token" },
        }),
      );

      expect(result.statusCode).toBe(401);
      expect(jsonBody(result)).toEqual({
        error: "invalid-credentials",
        message: expect.any(String),
      });
    });
  });

  describe("POST /auth/change-password", () => {
    it("returns 200 on successful password change, sending Cognito the raw access token", async () => {
      cognitoMock.on(ChangePasswordCommand).resolves({});

      const result = await handler(changePassword());

      expect(result.statusCode).toBe(200);
      expect(jsonBody(result)).toEqual({ message: "Password changed successfully" });
      expect(cognitoMock.commandCalls(ChangePasswordCommand)[0].args[0].input.AccessToken).toBe(
        "mock-access-token",
      );
    });

    it("returns 401 unauthenticated without an access token", async () => {
      const result = await handler(changePassword({}));

      expect(result.statusCode).toBe(401);
      expect(jsonBody(result)).toEqual({ error: "unauthenticated", message: expect.any(String) });
    });

    it("returns 401 invalid-credentials when the previous password is wrong", async () => {
      cognitoMock.on(ChangePasswordCommand).rejects(notAuthorized());

      const result = await handler(changePassword());

      expect(result.statusCode).toBe(401);
      expect(jsonBody(result)).toEqual({
        error: "invalid-credentials",
        message: expect.any(String),
      });
    });
  });

  describe.each([
    "POST /auth/login",
    "POST /auth/confirm-new-password",
    "POST /auth/refresh",
    "POST /auth/change-password",
  ])("%s", (routeKey) => {
    it("returns 400 invalid-request for a malformed body", async () => {
      const result = await handler(
        apiEvent({
          routeKey,
          claims: USER,
          headers: { authorization: "Bearer mock-access-token" },
          body: "{not json",
        }),
      );

      expect(result.statusCode).toBe(400);
      expect(jsonBody(result)).toEqual({ error: "invalid-request", message: expect.any(String) });
    });
  });

  describe("Unknown route", () => {
    it("returns 404 not-found for unmatched route", async () => {
      const result = await handler(apiEvent({ routeKey: "GET /auth/unknown" }));

      expect(result.statusCode).toBe(404);
      expect(jsonBody(result)).toEqual({ error: "not-found", message: expect.any(String) });
    });
  });
});
