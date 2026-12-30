import type { AuthenticationResultType } from "@aws-sdk/client-cognito-identity-provider";
import {
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
} from "@aws-sdk/client-cognito-identity-provider";

import type { HttpResult, Routes } from "../http-handler";
import { createHttpHandler, error, json, missingFields } from "../http-handler";

const cognito = new CognitoIdentityProviderClient({});
const CLIENT_ID = process.env.USER_POOL_CLIENT_ID ?? "";

const invalidCredentials = (message: string) => error(401, "invalid-credentials", message);

/** Cognito's response, or undefined when it rejects the credentials. */
const unlessNotAuthorized = async <T>(request: Promise<T>): Promise<T | undefined> => {
  try {
    return await request;
  } catch (failure) {
    if (failure instanceof Error && failure.name === "NotAuthorizedException") return undefined;
    throw failure;
  }
};

const requireAuthResult = (
  result: AuthenticationResultType | undefined,
): AuthenticationResultType => {
  if (!result) throw new Error("Cognito returned no authentication result");
  return result;
};

const sessionTokens = (result: AuthenticationResultType | undefined): HttpResult => {
  const { AccessToken, IdToken, RefreshToken } = requireAuthResult(result);
  return json(200, { accessToken: AccessToken, idToken: IdToken, refreshToken: RefreshToken });
};

export const routes: Routes = {
  "POST /auth/login": {
    run: async ({ body }) => {
      const missing = missingFields(body, ["email", "password"]);
      if (missing) return missing;

      const response = await unlessNotAuthorized(
        cognito.send(
          new InitiateAuthCommand({
            AuthFlow: "USER_PASSWORD_AUTH",
            ClientId: CLIENT_ID,
            AuthParameters: { USERNAME: String(body.email), PASSWORD: String(body.password) },
          }),
        ),
      );
      if (!response) return invalidCredentials("The email or password is incorrect.");

      if (response.ChallengeName === "NEW_PASSWORD_REQUIRED") {
        return json(200, { challengeName: response.ChallengeName, session: response.Session });
      }

      return sessionTokens(response.AuthenticationResult);
    },
  },

  "POST /auth/confirm-new-password": {
    run: async ({ body }) => {
      const missing = missingFields(body, ["email", "newPassword", "session"]);
      if (missing) return missing;

      const response = await unlessNotAuthorized(
        cognito.send(
          new RespondToAuthChallengeCommand({
            ClientId: CLIENT_ID,
            ChallengeName: "NEW_PASSWORD_REQUIRED",
            Session: String(body.session),
            ChallengeResponses: {
              USERNAME: String(body.email),
              NEW_PASSWORD: String(body.newPassword),
            },
          }),
        ),
      );
      if (!response) return invalidCredentials("This session has expired. Sign in again.");

      return sessionTokens(response.AuthenticationResult);
    },
  },

  "POST /auth/refresh": {
    run: async ({ body }) => {
      const missing = missingFields(body, ["refreshToken"]);
      if (missing) return missing;

      const response = await unlessNotAuthorized(
        cognito.send(
          new InitiateAuthCommand({
            AuthFlow: "REFRESH_TOKEN_AUTH",
            ClientId: CLIENT_ID,
            AuthParameters: { REFRESH_TOKEN: String(body.refreshToken) },
          }),
        ),
      );
      if (!response) return invalidCredentials("This session has expired. Sign in again.");

      const { AccessToken, IdToken } = requireAuthResult(response.AuthenticationResult);
      return json(200, { accessToken: AccessToken, idToken: IdToken });
    },
  },

  "POST /auth/change-password": {
    auth: true,
    run: async ({ event, body }) => {
      const token = event.headers.authorization?.replace(/^bearer\s+/i, "") ?? "";
      if (!token) return error(401, "unauthenticated", "Sign in to make this request.");

      const missing = missingFields(body, ["previousPassword", "proposedPassword"]);
      if (missing) return missing;

      const response = await unlessNotAuthorized(
        cognito.send(
          new ChangePasswordCommand({
            PreviousPassword: String(body.previousPassword),
            ProposedPassword: String(body.proposedPassword),
            AccessToken: token,
          }),
        ),
      );
      if (!response) return invalidCredentials("The current password is incorrect.");

      return json(200, { message: "Password changed successfully" });
    },
  },
};

export const handler = createHttpHandler(routes);
