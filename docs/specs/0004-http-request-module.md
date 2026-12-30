# HTTP request module spec

This spec gives the six HTTP Lambda handlers one shared module for routing, body parsing, claims and responses. It came out of a grilling session and is the current copy: if this spec and a closed ticket disagree, this spec wins. Terms such as **Draft**, **Slug Lock**, **Slot** and **Entry** are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

All of the work is in this repo. Every error body changes shape, but no client needs changes: personal-website and pokedex read only status codes, and paper-plane web reads the `error` and `message` fields that keep their meaning here.

## Problem Statement

The same HTTP plumbing is copied into six handlers: `auth-handler`, `auth-admin-handler`, `recipe-handler`, `recipe-image-handler`, `pokedex-handler` and `paper-plane-handler`. Each one has its own route `switch` or if-chain, its own `json()` helper and its own catch-all. The copies have drifted, and two of the differences are bugs:

- **A malformed body returns 500.** Auth and recipes call `JSON.parse(event.body ?? '{}')` directly, so invalid JSON throws into the catch-all. Only paper-plane parses safely and returns 400.
- **Three handlers decode the JWT themselves.** `auth-admin-handler`, `recipe-handler` and `recipe-image-handler` base64-decode the bearer token from the `Authorization` header without verifying it, instead of reading the claims API Gateway's JWT authorizer has already verified. Their `401 Unauthorised` checks can never fire, because every route that uses claims sits behind the authorizer.

The rest is inconsistency:

- **Error bodies differ.** Paper-plane sends `{ error: 'no-entry', message }`. The others send `{ error: 'Not found' }` in plain English, with a few snake_case codes (`slug_locked`, `invalid_slug`) mixed in. Recipe publish validation sends `{ errors }` with no `error` at all.
- **Only `auth-admin-handler` logs** before returning 500. The other handlers swallow the error, so failures leave no trace in CloudWatch.
- **Nothing checks code routes against Terraform routes.** A route can exist only in `terraform/prod/*.tf` or only in a handler, and nothing catches it.
- **Creating a user who already exists returns 500.** personal-website's `addUser` expects 409 and shows a "user exists" message, but `auth-admin-handler` lets Cognito's `UsernameExistsException` fall through to the catch-all.

## Solution

One module, `functions/http-handler.ts`, turns a route table into a Lambda handler. Each handler declares only its routes. The module does the dispatch, parses the body, reads and types the authorizer's claims, sends every error in one envelope and catches and logs anything a route throws.

Every error body becomes `{ error: '<kebab-code>', message: '<sentence>' }`, with extra fields where a client needs them. The `error` code is the stable value a client branches on. The `message` is for people.

A test reads the `routes` blocks in `terraform/prod/*.tf` and checks that each handler's route keys and `auth` flags match them.

## User Stories

1. As a client, I want a malformed JSON body to return 400, so that a bad request isn't reported as a server failure.
2. As a client, I want every error to carry a stable `error` code and a readable `message`, so that I can branch on the code and show the message.
3. As the owner, I want handlers to read only claims API Gateway has verified, so that no code path trusts an unverified token.
4. As the owner, I want every unexpected error logged before the 500 goes back, so that failures show in CloudWatch.
5. As the owner, I want a test to fail when a handler's routes and the Terraform routes disagree, so that a route can't be live without code or code without a route.
6. As the owner, I want a test to fail when a route expects a signed-in user but Terraform doesn't put the authorizer in front of it, so that claims are never missing in production.
7. As the owner, I want each handler to hold only its route logic, so that a new route is one table entry and one function.
8. As the owner, I want handler tests to build requests the way API Gateway sends them, claims included, so that the tests exercise the real claims path.
9. As an admin, I want adding an existing user to say the user exists, so that the user management page shows the right message instead of a generic failure.
10. As a Player, a recipe reader or a Pokedex visitor, I want every successful response unchanged, so that this change is invisible to me.

## Implementation Decisions

### Module

- **`createHttpHandler(routes)`** takes a map from route key (`'GET /recipes/{slug}'`, as in Terraform) to a route entry and returns the Lambda handler. A route key not in the map returns `404 not-found`.
- **A route entry** is `{ run, auth?: true, body?: 'required' }`. `run` receives the event, the parsed body and, when `auth` is set, the claims. It returns a response.
- **Claims** come from `event.requestContext.authorizer.jwt.claims`. API Gateway sends claims as a flat string map, so `cognito:groups` arrives as a string such as `"[admin contributor]"`. The module parses it into a `string[]`. A route with `auth: true` gets typed, non-optional claims: `sub`, `email?`, `name?` and `groups`. If the claims are missing on such a route, which can't happen behind the authorizer, the module returns `401 unauthenticated`.
- **`hasGroup(claims, group)`** is the one way to check a group. Admin and owner checks stay in route logic, because owner checks need the recipe loaded first.
- **Body parsing:** the module base64-decodes the body when `isBase64Encoded` is set. Malformed JSON or anything other than a JSON object returns `400 invalid-request`. A missing body becomes `{}`, so each route's own required-field checks still fire. A route with `body: 'required'` returns `400 invalid-request` for a missing body instead.
- **Raw headers stay on the event.** `POST /auth/change-password` still reads the access token from the `Authorization` header, because Cognito's `ChangePassword` needs the token itself.
- **Responses:** `json(status, body, headers?)` for success, and `error(status, code, message, extra?)` for errors. Both set `Content-Type: application/json`.
- **Catch-all:** anything a route throws is logged with `console.error` and returns `500 internal`. Routes map known errors themselves, before the catch-all sees them.
- **Paper-plane's `parseBody` moves into the module**, and every handler's `json()` or `jsonResponse()` helper and token decoder is deleted.

### Error codes

Every error body is `{ error, message }`, plus the extra fields listed. The table lists every code the handlers send after this change.

| Status | Code                                                                                  | Sent by                                  | Extra fields                           | Replaces                                                                              |
| ------ | ------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| 400    | `invalid-request`                                                                     | module                                   |                                        | `JSON.parse` throwing into a 500; paper-plane's `invalid-request`                     |
| 401    | `unauthenticated`                                                                     | module, auth change-password             |                                        | `Unauthorised`, `Authorization header is required`                                    |
| 404    | `not-found`                                                                           | module                                   |                                        | `Not found`; pokedex's unknown-route `Pokemon not found`                              |
| 500    | `internal`                                                                            | module                                   |                                        | `Internal server error`, auth's `Unexpected response`                                 |
| 400    | `missing-fields`                                                                      | auth, auth-admin, recipes, recipe images | `fields: string[]`                     | `email and password are required` and the other "x is required" messages              |
| 401    | `invalid-credentials`                                                                 | auth                                     |                                        | `Invalid credentials`                                                                 |
| 403    | `forbidden`                                                                           | auth-admin, recipes                      |                                        | `Forbidden`                                                                           |
| 409    | `user-exists`                                                                         | auth-admin                               |                                        | Cognito's `UsernameExistsException` falling through to 500                            |
| 400    | `invalid-slug`                                                                        | recipes                                  | `field`                                | `invalid_slug`                                                                        |
| 400    | `invalid-field`                                                                       | recipes, recipe images                   | `field`                                | `invalid_field`; recipe images accepting any `imageType` as a step and any `recipeId` |
| 400    | `invalid-step-id`                                                                     | recipes, recipe images                   | `field` on PATCH                       | `invalid_stepId`                                                                      |
| 400    | `duplicate-step-id`                                                                   | recipes                                  | `field`                                | `duplicate_stepId`                                                                    |
| 400    | `incomplete-recipe`                                                                   | recipes publish                          | `fields` (the current `errors` object) | `{ errors }`                                                                          |
| 404    | `recipe-not-found`                                                                    | recipes, recipe images                   |                                        | `Recipe not found`                                                                    |
| 404    | `step-not-found`                                                                      | recipe images                            |                                        | `step_not_found`                                                                      |
| 409    | `slug-taken`                                                                          | recipes                                  |                                        | `slug_taken`                                                                          |
| 409    | `slug-locked`                                                                         | recipes                                  |                                        | `slug_locked`                                                                         |
| 409    | `conflict`                                                                            | recipes, recipe images                   |                                        | `conflict`                                                                            |
| 404    | `pokemon-not-found`                                                                   | pokedex                                  |                                        | `Pokemon not found` for a missing or non-numeric ID                                   |
| 400    | `invalid-name`, `invalid-player`, `invalid-design`, `invalid-throw`, `invalid-cursor` | paper-plane                              | as today                               | unchanged                                                                             |
| 404    | `no-entry`                                                                            | paper-plane                              |                                        | unchanged                                                                             |
| 409    | `version-mismatch`                                                                    | paper-plane                              |                                        | unchanged                                                                             |
| 429    | `rate-limited`                                                                        | paper-plane                              | `Retry-After` header                   | unchanged                                                                             |

- **The recipe store's invalid-field codes become kebab-case** (`invalid-field`, `invalid-slug`, `invalid-step-id`, `duplicate-step-id`), so the handler passes them through, with no mapping table.
- **Messages are full sentences**, written when each handler migrates. The existing paper-plane and recipe messages stay.

### Handlers

- **Every handler exports its route table** next to its handler, so the Terraform check can read it.
- **`auth-handler`** maps `NotAuthorizedException` to `401 invalid-credentials` inside its route functions, not in a catch-all. An unexpected Cognito response throws, so the module returns `500 internal`. `POST /auth/change-password` is `auth: true` and still reads the raw access token from the header.
- **`auth-admin-handler`** routes are all `auth: true`. Each checks `hasGroup(claims, 'admin')` and returns `403 forbidden` otherwise. `POST /auth/users` maps `UsernameExistsException` to `409 user-exists`.
- **`recipe-handler`**: the `/me`, `/recipes/admin`, `/recipes/drafts` and `/recipes/{id}…` routes are `auth: true`. The unreachable `401` checks are deleted. A Draft's author comes from `claims.sub` and `claims.name ?? claims.email`, as today.
- **`recipe-image-handler`**: `POST /recipes/images/upload-url` is `auth: true`. A `recipeId` that isn't a string, or an `imageType` other than `cover` or `step`, returns `400 invalid-field` with that `field`.
- **`pokedex-handler`** has two public routes. Its success bodies don't change.
- **`paper-plane-handler`**: `POST /paper-plane/submissions` and `PUT /paper-plane/players/{playerId}/name` are `body: 'required'`, so a missing body still returns `400 invalid-request` and not `409 version-mismatch`. Its codes and messages don't change.

## Testing Decisions

### What makes a good test here

A test sends a request as API Gateway would and checks the status and body a client would see ("a malformed body returns 400 `invalid-request`"). Handler tests don't reach into the module, and module tests don't depend on any one handler.

### Seams

- **Module tests:** one suite covers dispatch and unknown routes, base64 and malformed bodies, missing bodies with and without `body: 'required'`, claims parsing (including the groups string, an empty groups string and a missing groups claim), `401 unauthenticated` when claims are missing on an `auth: true` route, and logging plus `500 internal` when a route throws.
- **`apiEvent({ routeKey, body?, claims?, headers?, pathParameters?, queryStringParameters? })`** is a shared test helper that builds an `APIGatewayProxyEventV2`. It puts claims in `requestContext.authorizer.jwt.claims` as flat strings, with groups in API Gateway's `"[a b]"` form. The three `fakeJwt` helpers and the `Authorization` headers they fill are deleted. Only the change-password test sets a raw header.
- **Terraform route check:** a test reads the `routes` blocks in `terraform/prod/*.tf` with the parsing approach in `functions/terraform-table.ts`, follows each route's `function` to its handler and checks that the handler's route table has exactly the same keys. Each route with `authorizer = "jwt"` must be `auth: true` in code, and each `auth: true` route must have the authorizer. Each handler is added to the check in the ticket that migrates it.
- **Handler tests** keep their current cases, rewritten to `apiEvent`, with assertions on the new codes. Each handler gains a malformed-body case if it has a body route.

Prior art: `functions/terraform-table.ts` and the persistence tests that use it to check DynamoDB schemas against Terraform.

## Out of Scope

- RFC 9457 `application/problem+json`. The first-party clients gain nothing from it, and it would break paper-plane web.
- Clients reading `message` or new codes. personal-website keeps branching on status alone. Using the codes is separate frontend work.
- Declaring admin-only routes in the route table. Group and owner checks stay in route logic.
- Request schema validation beyond "the body is a JSON object".
- CORS, which stays in the `http-api` Terraform module.
- An ADR. This spec is the record: the decision is easy to reverse, and the Terraform check enforces it.

## Further Notes

- Each ticket deploys on its own: no client reads the bodies that change, and paper-plane's codes stay the same.
- The first ticket moves paper-plane, which already sends the target envelope. That migration is a pure refactor and proves the module before any handler's wire output changes.

## Build tickets

Planning issue: [#379](https://github.com/vandelay87/akli-infrastructure/issues/379).

| #   | Ticket                                                                                                               | Blocked by |
| --- | -------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | [HTTP handler module, proven on paper-plane](https://github.com/vandelay87/akli-infrastructure/issues/380)           | Nothing    |
| 2   | [Auth handler through the HTTP handler module](https://github.com/vandelay87/akli-infrastructure/issues/381)         | 1          |
| 3   | [Auth admin handler through the HTTP handler module](https://github.com/vandelay87/akli-infrastructure/issues/382)   | 1          |
| 4   | [Recipe handler through the HTTP handler module](https://github.com/vandelay87/akli-infrastructure/issues/383)       | 1          |
| 5   | [Recipe image handler through the HTTP handler module](https://github.com/vandelay87/akli-infrastructure/issues/384) | 1          |
| 6   | [Pokedex handler through the HTTP handler module](https://github.com/vandelay87/akli-infrastructure/issues/385)      | 1          |
