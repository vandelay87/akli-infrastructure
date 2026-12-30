import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  ListUsersCommand,
  ListUsersInGroupCommand,
  AdminDeleteUserCommand,
  AdminAddUserToGroupCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";

import { apiEvent, type ApiEventClaims } from "../api-event";
import { handler } from "./auth-admin-handler";

const cognitoMock = mockClient(CognitoIdentityProviderClient);

const ADMIN: ApiEventClaims = {
  sub: "admin-user-id",
  email: "admin@example.com",
  groups: ["admin"],
};
const NON_ADMIN: ApiEventClaims = {
  sub: "regular-user-id",
  email: "user@example.com",
  groups: ["contributor"],
};

const parse = (result: APIGatewayProxyStructuredResultV2) => JSON.parse(result.body as string);

const listUsers = (claims: ApiEventClaims = ADMIN) =>
  apiEvent({ routeKey: "GET /auth/users", claims });

const createUser = (
  body: unknown = { email: "new@example.com", role: "contributor" },
  claims: ApiEventClaims = ADMIN,
) => apiEvent({ routeKey: "POST /auth/users", claims, body });

const deleteUser = (claims: ApiEventClaims = ADMIN) =>
  apiEvent({
    routeKey: "DELETE /auth/users/{userId}",
    claims,
    pathParameters: { userId: "target-user-id" },
  });

const usernameExists = (): Error => {
  const failure = new Error("An account with the given email already exists.");
  failure.name = "UsernameExistsException";
  return failure;
};

describe("Auth Admin Lambda handler", () => {
  beforeEach(() => {
    cognitoMock.reset();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("non-admin callers", () => {
    it.each([
      ["GET /auth/users", listUsers(NON_ADMIN)],
      ["POST /auth/users", createUser(undefined, NON_ADMIN)],
      ["DELETE /auth/users/{userId}", deleteUser(NON_ADMIN)],
    ])("returns 403 forbidden on %s", async (_, event) => {
      const result = await handler(event);

      expect(result.statusCode).toBe(403);
      expect(parse(result)).toEqual({ error: "forbidden", message: expect.any(String) });
      expect(cognitoMock.calls()).toHaveLength(0);
    });

    it("returns 403 forbidden when the caller has no groups", async () => {
      const result = await handler(listUsers({ sub: "no-groups" }));

      expect(result.statusCode).toBe(403);
      expect(parse(result)).toEqual({ error: "forbidden", message: expect.any(String) });
    });
  });

  describe("GET /auth/users", () => {
    it("classifies users as admin when they are in the admin Cognito group, contributor otherwise", async () => {
      cognitoMock.on(ListUsersCommand).resolves({
        Users: [
          {
            Username: "user-id-1",
            Attributes: [{ Name: "email", Value: "alice@example.com" }],
            UserStatus: "CONFIRMED",
            Enabled: true,
          },
          {
            Username: "user-id-2",
            Attributes: [{ Name: "email", Value: "bob@example.com" }],
            UserStatus: "FORCE_CHANGE_PASSWORD",
            Enabled: true,
          },
        ],
      });
      cognitoMock
        .on(ListUsersInGroupCommand, { GroupName: "admin" })
        .resolves({ Users: [{ Username: "user-id-1" }] });

      const result = await handler(listUsers());

      expect(result.statusCode).toBe(200);
      expect(parse(result)).toEqual([
        { email: "alice@example.com", userId: "user-id-1", role: "admin", status: "confirmed" },
        { email: "bob@example.com", userId: "user-id-2", role: "contributor", status: "pending" },
      ]);
    });

    it("paginates ListUsers and ListUsersInGroup so users and admins beyond page 1 are not lost", async () => {
      const page1Users = Array.from({ length: 60 }, (_, i) => ({
        Username: `user-${i + 1}`,
        Attributes: [{ Name: "email", Value: `user${i + 1}@example.com` }],
        UserStatus: "CONFIRMED" as const,
        Enabled: true,
      }));
      const page2Users = ["user-61", "late-admin", "user-63"].map((Username) => ({
        Username,
        Attributes: [{ Name: "email", Value: `${Username}@example.com` }],
        UserStatus: "CONFIRMED" as const,
        Enabled: true,
      }));
      cognitoMock
        .on(ListUsersCommand)
        .resolvesOnce({ Users: page1Users, PaginationToken: "users-next-page" })
        .resolvesOnce({ Users: page2Users });

      const adminPage1 = Array.from({ length: 60 }, (_, i) => ({
        Username: `admin-page1-${i + 1}`,
      }));
      adminPage1[0] = { Username: "user-1" };
      cognitoMock
        .on(ListUsersInGroupCommand, { GroupName: "admin" })
        .resolvesOnce({ Users: adminPage1, NextToken: "admins-next-page" })
        .resolvesOnce({ Users: [{ Username: "late-admin" }, { Username: "admin-page2-extra" }] });

      const result = await handler(listUsers());

      expect(result.statusCode).toBe(200);
      const body = parse(result) as Array<{ userId: string; role: string }>;
      expect(body).toHaveLength(63);
      expect(body.find((u) => u.userId === "late-admin")?.role).toBe("admin");
      expect(body.find((u) => u.userId === "user-1")?.role).toBe("admin");
      expect(body.find((u) => u.userId === "user-61")?.role).toBe("contributor");
    });

    it("returns contributor when no users are in the admin group", async () => {
      cognitoMock.on(ListUsersCommand).resolves({
        Users: [
          {
            Username: "user-id-1",
            Attributes: [{ Name: "email", Value: "alice@example.com" }],
            UserStatus: "CONFIRMED",
            Enabled: true,
          },
        ],
      });
      cognitoMock.on(ListUsersInGroupCommand, { GroupName: "admin" }).resolves({ Users: [] });

      const result = await handler(listUsers());

      expect(result.statusCode).toBe(200);
      expect(parse(result)).toEqual([
        {
          email: "alice@example.com",
          userId: "user-id-1",
          role: "contributor",
          status: "confirmed",
        },
      ]);
    });

    it("returns 500 internal when Cognito fails", async () => {
      cognitoMock
        .on(ListUsersCommand)
        .rejects(new Error("AccessDeniedException: not authorised to ListUsers"));

      const result = await handler(listUsers());

      expect(result.statusCode).toBe(500);
      expect(parse(result)).toEqual({ error: "internal", message: expect.any(String) });
    });
  });

  describe("POST /auth/users", () => {
    it("returns 201 with created user details", async () => {
      cognitoMock.on(AdminCreateUserCommand).resolves({
        User: {
          Username: "new-user-id",
          Attributes: [{ Name: "email", Value: "new@example.com" }],
          UserStatus: "FORCE_CHANGE_PASSWORD",
          Enabled: true,
        },
      });
      cognitoMock.on(AdminAddUserToGroupCommand).resolves({});

      const result = await handler(createUser());

      expect(result.statusCode).toBe(201);
      expect(parse(result)).toEqual({
        userId: "new-user-id",
        email: "new@example.com",
        status: "pending",
      });
      expect(cognitoMock.commandCalls(AdminAddUserToGroupCommand)[0].args[0].input).toMatchObject({
        Username: "new@example.com",
        GroupName: "contributor",
      });
    });

    it("returns 409 user-exists when the user already exists", async () => {
      cognitoMock.on(AdminCreateUserCommand).rejects(usernameExists());

      const result = await handler(createUser());

      expect(result.statusCode).toBe(409);
      expect(parse(result)).toEqual({ error: "user-exists", message: expect.any(String) });
      expect(cognitoMock.commandCalls(AdminAddUserToGroupCommand)).toHaveLength(0);
    });

    it("returns 400 missing-fields naming each missing field", async () => {
      const result = await handler(createUser({ email: "new@example.com" }));

      expect(result.statusCode).toBe(400);
      expect(parse(result)).toEqual({
        error: "missing-fields",
        message: expect.any(String),
        fields: ["role"],
      });
    });

    it("returns 400 invalid-request for a malformed body", async () => {
      const result = await handler(createUser('{"email":'));

      expect(result.statusCode).toBe(400);
      expect(parse(result)).toEqual({ error: "invalid-request", message: expect.any(String) });
    });
  });

  describe("DELETE /auth/users/{userId}", () => {
    it("returns 200 on successful user deletion", async () => {
      cognitoMock.on(AdminDeleteUserCommand).resolves({});

      const result = await handler(deleteUser());

      expect(result.statusCode).toBe(200);
      expect(parse(result)).toEqual({ message: "User deleted successfully" });
      expect(cognitoMock.commandCalls(AdminDeleteUserCommand)[0].args[0].input).toMatchObject({
        Username: "target-user-id",
      });
    });
  });
});
