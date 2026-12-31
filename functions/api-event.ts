import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

export interface ApiEventClaims {
  sub: string;
  email?: string;
  name?: string;
  groups?: string[];
}

export interface ApiEventOptions {
  routeKey: string;
  /** A string is sent as it is; anything else is sent as JSON. */
  body?: unknown;
  claims?: ApiEventClaims;
  headers?: Record<string, string>;
  pathParameters?: Record<string, string>;
  queryStringParameters?: Record<string, string>;
}

/**
 * An HTTP API event as API Gateway sends it, with the JWT authorizer's claims
 * as flat strings and groups in its `"[a b]"` form. Test support only.
 */
export const apiEvent = ({
  routeKey,
  body,
  claims,
  headers = {},
  pathParameters,
  queryStringParameters,
}: ApiEventOptions): APIGatewayProxyEventV2 => {
  const [method, template] = routeKey.split(" ");
  const path = template.replace(
    /\{(\w+)\}/g,
    (match, name: string) => pathParameters?.[name] ?? match,
  );
  const event = {
    version: "2.0",
    routeKey,
    rawPath: path,
    rawQueryString: new URLSearchParams(queryStringParameters).toString(),
    headers,
    requestContext: {
      accountId: "123456789012",
      apiId: "test-api",
      domainName: "test.execute-api.eu-west-2.amazonaws.com",
      domainPrefix: "test",
      http: { method, path, protocol: "HTTP/1.1", sourceIp: "127.0.0.1", userAgent: "test" },
      requestId: "test-request-id",
      routeKey,
      stage: "$default",
      time: "01/Jan/2026:00:00:00 +0000",
      timeEpoch: 0,
      ...(claims
        ? {
            authorizer: {
              principalId: "",
              integrationLatency: 0,
              jwt: { claims: flatClaims(claims), scopes: [] },
            },
          }
        : {}),
    },
    isBase64Encoded: false,
    ...(pathParameters ? { pathParameters } : {}),
    ...(queryStringParameters ? { queryStringParameters } : {}),
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  };
  return event;
};

const flatClaims = ({ sub, email, name, groups }: ApiEventClaims): Record<string, string> => {
  return {
    sub,
    ...(email === undefined ? {} : { email }),
    ...(name === undefined ? {} : { name }),
    ...(groups === undefined ? {} : { "cognito:groups": `[${groups.join(" ")}]` }),
  };
};

/** A response's body, parsed as JSON. Test support only. */
export const jsonBody = (result: APIGatewayProxyStructuredResultV2): unknown => {
  if (typeof result.body !== "string") throw new Error("The response has no body");
  return JSON.parse(result.body);
};
