import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminAddUserToGroupCommand,
  AdminDeleteUserCommand,
  ListUsersCommand,
  ListUsersInGroupCommand,
  type UserType,
} from "@aws-sdk/client-cognito-identity-provider";

import type { AuthRoute, AuthRouteRequest, HttpResult, Routes } from "../http-handler";
import { createHttpHandler, error, hasGroup, json, missingFields } from "../http-handler";

const cognito = new CognitoIdentityProviderClient({});
const USER_POOL_ID = process.env.USER_POOL_ID ?? "";
const ADMIN_GROUP = "admin";

type AdminUserStatus = "confirmed" | "pending";

type AdminUser = {
  email: string;
  userId: string;
  role: "admin" | "contributor";
  status: AdminUserStatus;
};

const normaliseStatus = (cognitoStatus: string | undefined): AdminUserStatus => {
  return cognitoStatus === "CONFIRMED" ? "confirmed" : "pending";
};

/** A route only an admin may call. */
const adminOnly = (run: (request: AuthRouteRequest) => Promise<HttpResult>): AuthRoute => {
  return {
    auth: true,
    run: async (request: AuthRouteRequest) =>
      hasGroup(request.claims, ADMIN_GROUP)
        ? run(request)
        : error(403, "forbidden", "Only an admin can manage users."),
  };
};

/** Cognito's response, or undefined when the user already exists. */
const unlessUserExists = async <T>(request: Promise<T>): Promise<T | undefined> => {
  try {
    return await request;
  } catch (failure) {
    if (failure instanceof Error && failure.name === "UsernameExistsException") return undefined;
    throw failure;
  }
};

const listAllUsers = async (): Promise<UserType[]> => {
  const users: UserType[] = [];
  let paginationToken: string | undefined;
  do {
    const page = await cognito.send(
      new ListUsersCommand({ UserPoolId: USER_POOL_ID, PaginationToken: paginationToken }),
    );
    if (page.Users) users.push(...page.Users);
    paginationToken = page.PaginationToken;
  } while (paginationToken);
  return users;
};

const listAllUsersInGroup = async (groupName: string): Promise<UserType[]> => {
  const users: UserType[] = [];
  let nextToken: string | undefined;
  do {
    const page = await cognito.send(
      new ListUsersInGroupCommand({
        UserPoolId: USER_POOL_ID,
        GroupName: groupName,
        NextToken: nextToken,
      }),
    );
    if (page.Users) users.push(...page.Users);
    nextToken = page.NextToken;
  } while (nextToken);
  return users;
};

export const routes: Routes = {
  "GET /auth/users": adminOnly(async () => {
    const [allUsers, adminGroupUsers] = await Promise.all([
      listAllUsers(),
      listAllUsersInGroup(ADMIN_GROUP),
    ]);

    const adminUsernames = new Set(
      adminGroupUsers.map((u) => u.Username).filter((name): name is string => Boolean(name)),
    );

    const users: AdminUser[] = allUsers.map((user) => ({
      email: user.Attributes?.find((attr) => attr.Name === "email")?.Value ?? "",
      userId: user.Username ?? "",
      role: user.Username && adminUsernames.has(user.Username) ? "admin" : "contributor",
      status: normaliseStatus(user.UserStatus),
    }));

    return json(200, users);
  }),

  "POST /auth/users": adminOnly(async ({ body }) => {
    const missing = missingFields(body, ["email", "role"]);
    if (missing) return missing;
    const email = String(body.email);

    const response = await unlessUserExists(
      cognito.send(
        new AdminCreateUserCommand({
          UserPoolId: USER_POOL_ID,
          Username: email,
          UserAttributes: [{ Name: "email", Value: email }],
        }),
      ),
    );
    if (!response) return error(409, "user-exists", "A user with this email already exists.");

    await cognito.send(
      new AdminAddUserToGroupCommand({
        UserPoolId: USER_POOL_ID,
        Username: email,
        GroupName: String(body.role),
      }),
    );

    return json(201, {
      userId: response.User?.Username ?? "",
      email,
      status: normaliseStatus(response.User?.UserStatus),
    });
  }),

  "DELETE /auth/users/{userId}": adminOnly(async ({ event }) => {
    await cognito.send(
      new AdminDeleteUserCommand({
        UserPoolId: USER_POOL_ID,
        Username: event.pathParameters?.userId,
      }),
    );

    return json(200, { message: "User deleted successfully" });
  }),
};

export const handler = createHttpHandler(routes);
