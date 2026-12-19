# Recipe store spec

This spec deepens the recipe store around the recipe lifecycle. It is finding #1 of the 2026-12-19 architecture review, and it builds on the recipe image key module (`functions/recipes/recipe-image.ts`, #344). It came out of a grilling session and is the current copy: if this spec and a closed ticket disagree, this spec wins. Terms such as **Draft**, **Published Recipe**, **Draft Expiry**, **Recipe Image**, **Slot** and **Slug Lock** are defined in [`GLOSSARY.md`](../../GLOSSARY.md). [ADR 0004](../adr/0004-recipe-images-are-removed-by-a-stream-function.md) explains why images are removed asynchronously.

All of the work is in this repo. personal-website needs no changes.

## Problem Statement

`recipe-store.ts` is shallow: an SDK input goes in and an SDK call comes out. The recipe lifecycle rules are therefore spread across five handler functions in `recipe-handler.ts` and the image resizer:

- **Draft TTL:** set on create, refreshed on edit, removed on publish, set again on unpublish.
- **Slug Lock and slug uniqueness.**
- **Images removed in an edit:** their `imageStatus` entries and their S3 variants.
- **Image cleanup on delete.**
- **Publish checks.**

The resizer sends its own `UpdateCommand`, and the handler tests assert about 65 expression strings instead of behaviour.

Because the rules are scattered, several bugs have gone unnoticed:

- No query pages past 1 MB, and get-by-slug scans the table even though `slug-index` exists.
- An expired Draft can still be read, edited and published until DynamoDB gets round to deleting it. Only the admin list hides it.
- When a Draft expires, its images stay in S3 forever.
- Deleting a recipe removes at most 1,000 image objects and never touches `uploads/`. It also deletes the images before the row, so a failure in between leaves a recipe with no images.
- The Slug Lock holds only once an image is processed. If the slug changes while an upload is in progress, the resizer can't find the recipe and the image is lost.
- PATCH writes almost any field in the body to the row. A client can set `imageStatus` itself, which gets around the publish check and the Slug Lock.

## Solution

A **Recipe store** holds every lifecycle rule once and returns typed outcomes. It sits above a narrow **persistence port** with two adapters: DynamoDB+S3 for production, and in-memory for tests. The store decides what a recipe's next state is. An adapter only loads rows, commits them with a precondition, and handles image objects. The recipe handler keeps auth, request parsing and the mapping from outcomes to HTTP. The image handler and the resizer call the store too.

Every removed recipe row, whether deleted or expired, has its images cleaned up by one function on the table's stream (ADR 0004). A one-off script removes images that were orphaned before the stream existed.

## User Stories

1. As the owner, I want every recipe lifecycle rule in one module, so that changing a rule means changing one place.
2. As the owner, I want tests that state lifecycle rules in domain terms ("an edit to a Draft refreshes its expiry"), so that a refactor doesn't break hundreds of expression-string assertions.
3. As the owner, I want an expired Draft to be gone everywhere from the moment it expires, so that nobody edits or publishes a recipe that is about to disappear.
4. As the owner, I want images removed along with any recipe that is deleted or expires, so that the bucket holds only images that belong to a live recipe.
5. As the owner, I want images that were already orphaned removed once, so that the bucket starts clean.
6. As the owner, I want a slug change refused while an upload is in progress, so that an upload is never lost.
7. As the owner, I want only editable fields accepted on an edit, so that no client can mark images as processed or get around the Slug Lock.
8. As the owner, I want lists and slug lookups to stay correct as the table grows, so that nothing silently stops at 1 MB.
9. As a reader, I want a recipe's page and the recipe list to behave exactly as they do today, so that this change is invisible to me.

## Implementation Decisions

### Shape

- **The Recipe store** (`functions/recipes/recipe-store.ts`, rewritten) is built by a factory that takes a persistence port and a clock. It is the only code that knows the lifecycle rules.
- **The persistence port** is a TypeScript interface with these operations:
  - Get a recipe by id.
  - Find every row holding a slug, through `slug-index`.
  - Paged queries by status and by author.
  - Read the tags of Published Recipes.
  - Commit a row with a precondition.
  - Delete a row with a precondition.
  - Delete a set of Recipe Images' variant objects.
  - Presign an upload URL.

  Preconditions are a small closed union. Each one has a DynamoDB condition expression and an in-memory equivalent, and the contract suite proves the two agree.

- **The DynamoDB+S3 adapter** is given its DynamoDB client, S3 client, table name and bucket name. It reads no environment variables when the module is imported. The Lambda entry points read the environment and build the adapter. The adapter pages every query and every listing to the end.
- **The in-memory adapter** keeps rows in a map and records the image objects it was asked to delete, so tests can check them.
- **Outcomes:** `ok`, `not_found`, `slug_taken`, `slug_locked`, `conflict`, `invalid` (publish checks, with the same field errors as today) and `invalid_field`. The store returns domain types, including a `processedAt` on each Slot's image. Converting `imageStatus` into those types moves from `composeImageProcessedAt` into the adapter.

### Store operations

- **Reads:** get by id, get a Published Recipe by slug (through `slug-index`), list Published Recipes, the admin list (published and drafts), list by author, and the tag counts of Published Recipes. The tags come from a paged query on `status-createdAt-index` that reads only the tags, not from a scan. Expired Drafts are left out of every read.
- **`create`:** with a requested or generated `draft-<id>` slug. The new recipe is a Draft with a fresh expiry.
- **`patch`:**
  - Accepts only `title`, `intro`, `prepTime`, `cookTime`, `servings`, `tags`, `ingredients`, `steps`, `coverImage` and `slug`.
  - Ignores any other field, so the editor's `status` is still accepted silently.
  - Returns `invalid_field` when an editable field has the wrong type.
  - Keeps the existing step ID checks and strips `processedAt` from the body.
  - Refreshes a Draft's expiry.
  - Removes the `imageStatus` entries of images the edit drops, then deletes their variants, working out which images were dropped from the row as it was before the commit.
- **`publish` and `unpublish`:** publish applies the publish checks and returns `invalid` with field errors. Both are idempotent. Unpublishing makes the recipe a Draft with a fresh expiry.
- **`delete`:** removes the row only. The stream function removes the images (ADR 0004).
- **`startImageUpload`:** checks the recipe and the step, records the upload as in progress, and returns a presigned URL. The URL is valid for 15 minutes. The upload holds the Slug Lock for 5 minutes longer, because S3 checks a presigned URL's expiry only when an upload starts and the resizer still has to process the image. Starting an upload also removes the in-progress entries that have lapsed, so the map doesn't grow. If the slug changes between the read and the commit, the outcome is `conflict`.
- **`markImageProcessed`:** stamps `imageStatus` and clears the upload's in-progress entry. It returns `not_found` for a recipe that is missing or expired.

### Lifecycle rules

- **Draft Expiry:** a Draft whose `ttl` is in the past is gone. Reads leave it out. `patch`, `publish`, `unpublish`, `delete`, `startImageUpload` and `markImageProcessed` return `not_found` for it.
- **Claiming a slug:** a create or a slug change looks up every row holding the slug.
  - If a live recipe other than this one holds it, the outcome is `slug_taken`.
  - If only expired Drafts hold it, the store first deletes each of them, with a precondition that it is still an expired Draft. If that delete fails, the outcome is `slug_taken`. These deletes go through the stream like any other removal, so their images are cleaned up. Because the removal happens before any new upload, the cleanup's "older than the removal" guard can't touch the new recipe's images.
- **Two requests claiming one slug at once:** accepted. The check reads first and writes afterwards, and there is one admin author. Because `slug_taken` is part of the interface, a later fix (a slug-claim item written in the same transaction) needs no interface change.
- **Slug Lock:** a slug change is refused with `slug_locked` while `imageStatus` has any entry, or while any in-progress upload is still unexpired. The commit's precondition checks the same thing atomically. When it fails, the outcome is `slug_locked` if the lock is the reason and `conflict` otherwise, as today.

### Stored data

- Rows keep their current shape. `imageStatus` stays keyed by the processed image key.
- The only new attribute is one map of in-progress uploads, from processed image key to the time the upload lapses. No data migration is needed.

### Image cleanup (ADR 0004)

- **The stream:** the recipes table gets `stream_enabled` with `OLD_IMAGE`. This is an in-place change to the existing table, so the table isn't replaced and `prevent_destroy` isn't triggered.
- **The function:** `recipes-image-cleanup` goes through the `lambda-function` module, with a 30-day log group and an entry in `functions/build.ts`. Its event source mapping is filtered to `REMOVE` events, retries a failing batch three times, splits a failing batch to isolate the bad record, and sends whatever still fails to an SQS queue (`recipes-image-cleanup-failures`) that keeps messages for 14 days.
- **What it deletes:** for each removed row, the function lists `recipes/<slug>/` and `uploads/recipes/<slug>/` in full. It deletes only objects whose `LastModified` is strictly before the record's `ApproximateCreationDateTime`. That time is rounded down to the second, so the guard can only err toward keeping an object. Prefixes come from `recipe-image.ts`.
- **The resizer:** it still writes variants before stamping, so that a retry works. When `markImageProcessed` returns `not_found`, it deletes the variants it just wrote, because they are newer than the removal and the cleanup would leave them.

### Orphan backfill

- An owner-run script, `scripts/recipe-images-orphans.ts`, runs through a `pnpm` script.
- It lists the slug prefixes under `recipes/` and `uploads/recipes/`, and treats a prefix as orphaned when no row holds its slug. An expired Draft that DynamoDB hasn't deleted yet still counts as holding its slug, because the stream cleans it up later.
- It runs as a dry run by default and deletes only with `--apply`.
- It builds the DynamoDB+S3 adapter with explicit table and bucket names.
- The owner runs it once, after the stream cleanup is deployed.

### API

- Routes, status codes and response shapes stay the same, apart from these changes:
  - Expired Drafts return 404 and are left out of every list.
  - `slug_locked` also covers an upload in progress.
  - Issuing an upload URL returns 409 `conflict` when the recipe's slug changes while the upload is being recorded.
  - PATCH ignores fields that aren't editable and returns 400 `invalid_field` for an editable field with the wrong type.
  - A delete returns before the images are gone.
- A malformed body returning 500, and JWT payloads decoded without being verified, belong to architecture finding #4 and are not touched here.

## Testing Decisions

### What makes a good test here

A test states a lifecycle rule or an HTTP behaviour someone would notice ("publishing with a cover image still processing returns 400 with `coverImage.processedAt`"). It doesn't assert expression strings or SDK command shapes, except in the adapter's own tests.

### Seams

- **Store:** every rule above is tested against the in-memory adapter, with a fixed clock.
- **Handlers:** `recipe-handler` and `recipe-image-handler` tests cover auth, request parsing and the mapping from outcomes to HTTP, against the in-memory adapter. The current 3,307-line handler test is rewritten on this basis.
- **Contract suite:** one shared suite runs against both adapters. It covers:
  - Each precondition holds or fails the same way in both adapters.
  - Queries page past one page.
  - Slug lookup returns every holder.
  - Expired rows are still returned to the store, which does its own filtering.

  The DynamoDB run needs DynamoDB Local. It runs as `pnpm test:contract`, so `pnpm test` stays Docker-free. CI runs it against an `amazon/dynamodb-local` service container in `check-and-plan`, before the plan.

- **Schema check:** the DynamoDB adapter's test table is built from a schema constant exported by the adapter. A unit test checks that constant against the table's indexes in `terraform/prod/recipes.tf`.
- **S3 side of the adapter, cleanup function and resizer:** tested with `aws-sdk-client-mock`, as the repo does today. The cleanup tests cover full paging, both prefixes, the `LastModified` guard and ignoring non-`REMOVE` records.
- **Terraform:** a root `terraform test` checks that the stream is on with `OLD_IMAGE`, that the event source mapping filters to `REMOVE` with an on-failure destination, and that the cleanup function can reach only the recipe image bucket.
- **Backfill script:** tested in `test/scripts/`, covering dry run against `--apply` and keeping the prefixes of expired Drafts DynamoDB hasn't deleted yet.

## Out of Scope

- A slug-uniqueness guard against two requests claiming one slug at once.
- The shared HTTP request module, body-parsing errors and JWT handling (finding #4).
- An alarm on the cleanup failure queue, which comes with the errors alarm in the `lambda-function` module (finding #6).
- Changing how `imageStatus` is keyed, or any other stored-data migration.
- Paginating the HTTP API. The store pages internally and the API still returns full lists.
- Any personal-website change.

## Further Notes

- The ticket order keeps `main` deployable throughout. Until ticket 5, `delete` still removes images synchronously, now with full paging and with the row deleted first. Ticket 5 switches it to row-only in the same change that turns on the stream, so there is never a version where nothing removes the images.
- The image key scheme stays in `recipe-image.ts`. The store, the adapter, the cleanup function and the script all derive keys and prefixes from it.

## Build tickets

Planning issue: [#347](https://github.com/vandelay87/akli-infrastructure/issues/347).

| #   | Ticket                                                                                                                         | Blocked by |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| 1   | [Recipe reads through the Recipe store](https://github.com/vandelay87/akli-infrastructure/issues/348)                          | Nothing    |
| 2   | [Create, publish, unpublish and delete through the Recipe store](https://github.com/vandelay87/akli-infrastructure/issues/351) | 1          |
| 3   | [Edit (PATCH) through the Recipe store, editable fields only](https://github.com/vandelay87/akli-infrastructure/issues/349)    | 2          |
| 4   | [Uploads and image processing through the Recipe store](https://github.com/vandelay87/akli-infrastructure/issues/352)          | 3          |
| 5   | [Stream cleanup of removed recipes' images](https://github.com/vandelay87/akli-infrastructure/issues/353)                      | 2, 4       |
| 6   | [Orphan recipe image backfill script](https://github.com/vandelay87/akli-infrastructure/issues/350)                            | 5          |
