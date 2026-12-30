import type {
  APIGatewayEventRequestContextJWTAuthorizer,
  APIGatewayEventRequestContextV2WithAuthorizer,
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";

export type HttpResult = APIGatewayProxyStructuredResultV2;

export type Body = Record<string, unknown>;

export interface RouteRequest {
  event: APIGatewayProxyEventV2;
  body: Body;
}

/** The claims of a user API Gateway's JWT authorizer has verified. */
export interface Claims {
  sub: string;
  email?: string;
  name?: string;
  groups: string[];
}

export interface AuthRouteRequest extends RouteRequest {
  claims: Claims;
}

export interface PublicRoute {
  auth?: undefined;
  body?: "required";
  run: (request: RouteRequest) => Promise<HttpResult>;
}

/** A route behind the JWT authorizer, which gets the signed-in user's claims. */
export interface AuthRoute {
  auth: true;
  body?: "required";
  run: (request: AuthRouteRequest) => Promise<HttpResult>;
}

export type Route = PublicRoute | AuthRoute;

export type Routes = Record<string, Route>;

export const hasGroup = (claims: Claims, group: string): boolean => claims.groups.includes(group);

export const json = (
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResult => {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
};

/** Every code an error body's `error` field carries, as in the HTTP request module spec. */
export type ErrorCode =
  | "invalid-request"
  | "unauthenticated"
  | "not-found"
  | "internal"
  | "missing-fields"
  | "invalid-credentials"
  | "forbidden"
  | "user-exists"
  | "invalid-slug"
  | "invalid-field"
  | "invalid-step-id"
  | "duplicate-step-id"
  | "incomplete-recipe"
  | "recipe-not-found"
  | "step-not-found"
  | "slug-taken"
  | "slug-locked"
  | "conflict"
  | "pokemon-not-found"
  | "invalid-name"
  | "invalid-player"
  | "invalid-design"
  | "invalid-throw"
  | "invalid-cursor"
  | "no-entry"
  | "version-mismatch"
  | "rate-limited";

export const error = (
  statusCode: number,
  code: ErrorCode,
  message: string,
  extra: Record<string, unknown> = {},
): HttpResult => {
  return json(statusCode, { error: code, message, ...extra });
};

/** A `400 missing-fields` naming each field the body lacks, or undefined when it has them all. */
export const missingFields = (body: Body, fields: string[]): HttpResult | undefined => {
  const missing = fields.filter((field) => !body[field]);
  if (missing.length === 0) return undefined;
  return error(
    400,
    "missing-fields",
    `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} required.`,
    { fields: missing },
  );
};

export const isObject = (value: unknown): value is Body =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The body as a JSON object, `{}` when there is none, or undefined when it is anything else. */
const parseBody = (event: APIGatewayProxyEventV2): Body | undefined => {
  if (!event.body) return {};
  try {
    const parsed: unknown = JSON.parse(
      event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body,
    );
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The authorizer's claims, which API Gateway flattens to strings: groups
 * arrive as `"[admin contributor]"`.
 */
const claimsOf = (event: APIGatewayProxyEventV2): Claims | undefined => {
  const context = event.requestContext as Partial<
    APIGatewayEventRequestContextV2WithAuthorizer<APIGatewayEventRequestContextJWTAuthorizer>
  >;
  const claims = context.authorizer?.jwt?.claims;
  if (typeof claims?.sub !== "string") return undefined;
  const { sub, email, name, "cognito:groups": groups } = claims;
  return {
    sub,
    ...(typeof email === "string" ? { email } : {}),
    ...(typeof name === "string" ? { name } : {}),
    groups: Array.isArray(groups)
      ? groups
      : String(groups ?? "")
          .replace(/^\[|\]$/g, "")
          .split(/\s+/)
          .filter(Boolean),
  };
};

const invalidRequest = () => error(400, "invalid-request", "Request body must be a JSON object.");

export const createHttpHandler = (routes: Routes) => {
  return async (event: APIGatewayProxyEventV2): Promise<HttpResult> => {
    const route = Object.hasOwn(routes, event.routeKey) ? routes[event.routeKey] : undefined;
    if (!route) return error(404, "not-found", "There is no route for this request.");
    if (route.body === "required" && !event.body) return invalidRequest();
    const body = parseBody(event);
    if (!body) return invalidRequest();
    try {
      if (!route.auth) return await route.run({ event, body });
      const claims = claimsOf(event);
      if (!claims) return error(401, "unauthenticated", "Sign in to make this request.");
      return await route.run({ event, body, claims });
    } catch (failure) {
      console.error(`${event.routeKey} failed`, failure);
      return error(500, "internal", "Internal server error");
    }
  };
};
