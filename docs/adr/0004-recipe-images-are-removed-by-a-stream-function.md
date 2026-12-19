# Recipe images are removed by a stream function, not by the code that deletes the recipe

When a recipe's row leaves the recipes table, its Recipe Images are removed by a cleanup function on the table's DynamoDB stream. The row may leave because someone deleted the recipe, or because DynamoDB removed an expired Draft. The function deletes everything under the recipe's slug in `recipes/` and `uploads/recipes/`, but only objects last modified before the row was removed. Deleting a recipe therefore deletes only the row, and the images follow a few seconds later.

Drafts that expire are removed by DynamoDB itself, so a stream is the only place that sees them go. Running every removal through that one path means there is one cleanup to get right and one to test. It also guarantees the row is gone before its images are. A reused slug stays safe because of the "older than the removal" guard. The Recipe store supports that guard: before handing a slug to a new recipe, it deletes any expired Draft still holding that slug, so the removal always comes before the new recipe's uploads.

## Considered options

- **Delete the images synchronously when a recipe is deleted, and use the stream only for expired Drafts.** Rejected because it means two code paths for the same job, and the synchronous path has to get the row-and-images ordering right on its own.
- **An S3 lifecycle rule.** Rejected because S3 can't tell which slug prefixes still belong to a live recipe.
- **Leave the images of expired Drafts in place.** Rejected because they would pile up in the bucket forever.

## Consequences

- A failing batch is retried, then sent to an SQS on-failure queue, so a removal is never lost silently.
- Images that were orphaned before the stream existed are removed once, by an owner-run script.
- If the resizer writes variants for a recipe that is already gone, it deletes them itself. Those variants are newer than the removal, so the cleanup would never touch them.
