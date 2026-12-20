# Paper Plane entries store spec

This spec makes the Paper Plane entries store a real seam with two adapters, and gives the rate limiter the same treatment. It is finding #3 of the 2026-12-19 architecture review. It came out of a grilling session and is the current copy: if this spec and a closed ticket disagree, this spec wins. Terms such as **Player**, **Entry**, **Best**, **Leaderboard**, **Rank**, **Rescore** and **Moderation** are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

All of the work is in this repo. The paper-plane game repo needs no changes, and the HTTP API stays exactly as it is.

## Problem Statement

The entries store already has a good interface: `putIfBest`, `rankOf`, `leaderboardSlice` and the rest say what the Leaderboard needs, not how DynamoDB does it. But it reads its table name and builds its client from the environment when the module is imported, so nothing can hand it a different table or a fake. That has three costs:

- **The moderation script copies store logic.** It can't call the store, because the store would read the Lambda's environment. So it has its own hard-coded table name, its own copy of the rename, and a delete the store doesn't have at all.
- **Three test files each hand-write a partial fake table** behind a mocked SDK client: the handler test, the Rescore test and the moderation test. Each fake honours only the conditions its author thought of. The handler test's fake ignores `putIfBest`'s condition entirely, so no handler test can show that a shorter throw leaves a Player's Best in place.
- **Tests must set `process.env` before importing** the module under test, and the rate limiter and its hand-written counter fake have the same problem.

The store also carries two read-time fixes for Entries stored before a field existed: it assigns an Entry ID on first read when one is missing, and it reads a missing release height as thrown from the shoulder. Every caller that needs Entry IDs has to go through the extra lookup paths these fixes require.

## Solution

The **entries store interface** becomes the seam itself, with two adapters: DynamoDB for production, in-memory for tests and nothing else. Unlike the Recipe store there is no rules layer above a narrower port, because the rules that matter (only a Best is kept, ties share a Rank, a Rescore never overwrites a Player's change) are the write conditions themselves. A shared contract suite proves both adapters keep them.

Every adapter is built by a factory that is given its client, table name and settings. Only the Lambda entry points and the moderation script read configuration. The handler, Rescore and Leaderboard are built from factories that take the store and the other dependencies they need. The moderation script calls the store for both delete and rename.

The **rate limiter** gets the same shape: one interface, a DynamoDB adapter and an in-memory fixed-window adapter, with its own contract suite.

A one-off **backfill script** gives every stored Entry an Entry ID and a release height. Once it has run in production, the store drops its two read-time fixes.

## User Stories

1. As the owner, I want the moderation script to delete and rename Entries through the same store the API uses, so that a change to how Entries are stored can't leave the script behind.
2. As the owner, I want handler tests that show a shorter throw never replaces a Player's Best, so that the most important Leaderboard rule is covered where the request comes in.
3. As the owner, I want one in-memory entries adapter shared by the handler, Rescore and moderation tests, so that I maintain one fake instead of three partial ones.
4. As the owner, I want proof that the in-memory adapter behaves like DynamoDB, so that tests passing against it mean the real thing works.
5. As the owner, I want tests that state Leaderboard rules in domain terms ("Entries at the same distance share a Rank"), so that a refactor doesn't break assertions about SDK command shapes.
6. As the owner, I want no test to set environment variables before importing the code under test, so that test setup is ordinary function calls.
7. As the owner, I want the rate limiter testable through an in-memory adapter, so that handler tests about limits don't depend on a hand-written counter fake.
8. As the owner, I want a Rescore test that shows a Player's change during a Rescore is never overwritten, written against the in-memory adapter, so that the guarantee is tested without mocking the SDK.
9. As the owner, I want every stored Entry to have an Entry ID and a release height, so that the store no longer needs fixes for old Entries.
10. As the owner, I want the backfill safe to run while Players are submitting and while a Rescore is running, so that I don't have to take the game down to run it.
11. As the owner, I want the backfill safe to run twice, so that a failure partway through just means running it again.
12. As the owner, I want a Leaderboard slice to come back with each Entry's public Entry ID, so that callers don't have to look the IDs up separately.
13. As a Player, I want the Leaderboard, my Rank, my Entry and the replay of any Entry to behave exactly as they do today, so that this change is invisible to me.
14. As a Player, I want my Best kept when I submit a shorter throw, as today.
15. As a Player, I want my rename and my submissions rate-limited as they are today, no more and no less.

## Implementation Decisions

### Entries store

- **The interface** has these operations:
  - `putIfBest`: writes the Entry only if the Player has none yet or this throw went further. Returns whether it was written. A new Entry gets an Entry ID.
  - `getEntry`: the Player's Entry, or none.
  - `rankOf`: 1 plus the number of Entries strictly further than a distance.
  - `leaderboardSlice`: up to a limit of Entries, furthest first, starting after a given Entry. Each row carries its Entry ID, display name, distance and silhouette.
  - `playerIdOfEntry`: the Player behind a public Entry ID, or none.
  - `allEntries`: every Entry, a page at a time, for Rescore.
  - `rename`: sets an Entry's display name and update time. Returns false when the Player has no Entry.
  - `deleteEntry`: removes the Player's Entry and returns it, or returns none when there was nothing to delete. This is new, for Moderation.
  - `rewriteRescored`: rewrites an Entry's distance, silhouette and simulation version only if the Entry hasn't changed since it was read. Returns whether it was written.
- **`entryIdOf` and `entryIdsOf` leave the interface.** Every stored Entry carries its Entry ID after the backfill, so the stored entry type makes it required.
- **The `by-distance` index projection doesn't change.** It doesn't hold the Entry ID, and changing a projection rebuilds the index, which takes the Leaderboard down while it rebuilds. Instead, the DynamoDB adapter's `leaderboardSlice` batch-gets the Entry IDs for the slice itself, including retrying unprocessed keys. The in-memory adapter just reads them.
- **Display names are checked by the caller.** `rename` stores the name it is given. The handler and the moderation script each check the name first, as the handler does today.
- **The DynamoDB adapter** is built by a factory given its document client, its table name and an Entry ID generator (random UUIDs by default). It reads no environment variables. Its write conditions are the ones the store uses today.
- **The in-memory adapter** keeps Entries in a map. It orders the Leaderboard furthest first, breaks ties in a fixed order, as DynamoDB does, and pages from a given Entry. It is given an Entry ID generator, so tests can predict IDs. It keeps a best-only write, tied Ranks, the rename and delete preconditions and the Rescore precondition exactly as the DynamoDB adapter does.
- **The read-time fixes for old Entries are removed**: assigning a missing Entry ID on read, and defaulting a missing release height to shoulder height.

### Rate limiter

- **The interface** has one operation, `take`: count one request against a key for a fixed window, unless the key has already used up that window. When it has, say how long until the window ends.
- **The DynamoDB adapter** is built by a factory given its client and table name. Its counting and expiry are as today.
- **The in-memory adapter** counts per key and window in a map, with the same window arithmetic and the same retry-after.

### Callers

- **The handler** is built by a factory given the entries store, the rate limiter, the origin check (whether a request came through CloudFront) and a clock. The exported Lambda handler reads the environment once and builds the DynamoDB adapters.
- **The origin check becomes a dependency without its own adapter.** Handler tests pass a stub. Only the origin module's own test mocks Secrets Manager.
- **Rescore** is built by a factory given the entries store. The exported Lambda handler builds the DynamoDB adapter. The retry logic, which reads an Entry again after a Player's change and gives up after five attempts, is unchanged.
- **The Leaderboard module** (cursors, paging and tied Ranks across pages) is given the entries store. It takes Entry IDs straight from `leaderboardSlice`.
- **The moderation script** builds the DynamoDB adapter for `paper-plane-entries` in `eu-west-2` and calls `deleteEntry` and `rename`. Its command-line behaviour, messages and exit codes are unchanged.

### Backfill

- **A one-off script** scans the entries table and, for each Entry, sets the Entry ID only if it's missing and the throw's release height to shoulder height only if it's missing.
- **It never touches the update time.** So a Rescore running at the same time still sees the Entry as unchanged, a submit running at the same time keeps its own values, and running the script twice changes nothing.
- **It talks to DynamoDB directly**, not through the store, so the long-lived interface doesn't carry a one-off method. The owner runs it with their own credentials, as with the moderation script.
- **It is deleted** in the change that removes the store's read-time fixes, once it has run in production.

### Configuration

- Adapters and factories take configuration as arguments. Only the Lambda entry points and the scripts read the environment or hard-code a table and region.

## Testing Decisions

### What makes a good test here

A test states a Leaderboard rule or an HTTP behaviour someone would notice ("a shorter throw returns the stored Best and leaves the Entry unchanged"). It doesn't assert expression strings or SDK command shapes, except in an adapter's own unit tests.

### Seams

- **Contract suites:** one shared suite runs against both entries adapters. It covers:
  - A first throw is written, a further throw replaces the Best, and a shorter or equal throw doesn't.
  - Entries at the same distance share a Rank.
  - A Leaderboard slice continues correctly into the next and carries Entry IDs.
  - An Entry ID finds its Player, and an unknown one finds none.
  - Rename and delete of a Player with no Entry return false and none.
  - `rewriteRescored` fails once the Entry has changed since it was read.
  - `allEntries` returns every Entry across more than one page.

  A second suite does the same for the rate limiter: counts up to the limit, refuses after it with the right retry-after, and starts again in a new window. Both run in memory under `pnpm test` and against DynamoDB Local under `pnpm test:contract`, as the recipe persistence contract does. CI already runs `pnpm test:contract` against a DynamoDB Local service container.
- **Schema check:** each DynamoDB adapter's contract test builds its table from a schema constant the adapter exports. A unit test checks those constants against the tables and indexes in `paper_plane.tf`, as the recipe persistence adapter does.
- **Handler:** tests cover routing, request checks, rate limits, origin trust and the mapping from store results to HTTP. They run against the in-memory entries adapter, the in-memory rate limiter and a stubbed origin check. They replace the hand-written table and counter fakes.
- **Rescore:** tests run against the in-memory entries adapter. To simulate a Player's change landing mid-Rescore, a test wraps the adapter so the Player writes just before a Rescore write.
- **Moderation script:** tests run against the in-memory entries adapter and keep the existing cases.
- **Adapter unit tests:** anything only the DynamoDB adapter does, such as retrying unprocessed keys in the batch-get for `leaderboardSlice`, is tested with `aws-sdk-client-mock`.
- **Backfill script:** tested in the scripts tests with a mocked client. It covers paging through the whole table, setting only missing fields, and leaving the update time alone.

Prior art: the recipe persistence contract suite and its in-memory and DynamoDB runs, and `recipe-handler.test.ts` building its handler from the in-memory adapter.

## Out of Scope

- Changing the `by-distance` index projection.
- The shared HTTP request module, body-parsing errors and claims handling (finding #4).
- A function manifest shared by the build and Terraform, and validating environment variables at cold start (finding #5).
- An errors alarm on the Paper Plane functions (finding #6).
- Any change to the HTTP API, the game, rate-limit values or Rescore's retry rules.
- A Moderation UI.

## Further Notes

- The ticket order keeps `main` deployable throughout. The interface is final from ticket 2, and the DynamoDB adapter keeps the old-Entry fixes inside it until ticket 6. The old store module stays beside the new one until every caller has moved. The store drops its read-time fixes only after the backfill has run in production, so no deployed version reads an Entry it can't handle.
- The spec's four tickets were re-sliced into six so each fits one session: the store seam starts with Rescore, the handler moves once both seams exist, and one cleanup ticket removes everything kept for the transition.

## Build tickets

Planning issue: [#362](https://github.com/vandelay87/akli-infrastructure/issues/362).

| # | Ticket                                                                                                                                   | Blocked by                         |
| - | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 1 | [Paper Plane Entry backfill script](https://github.com/vandelay87/akli-infrastructure/issues/364)                                        | Nothing                            |
| 2 | [Entries store seam, starting with Rescore](https://github.com/vandelay87/akli-infrastructure/issues/365)                                | Nothing                            |
| 3 | [Paper Plane rate limiter seam](https://github.com/vandelay87/akli-infrastructure/issues/366)                                            | Nothing                            |
| 4 | [Handler and Leaderboard through the injected store and limiter](https://github.com/vandelay87/akli-infrastructure/issues/367)           | 2, 3                               |
| 5 | [Moderation through the entries store](https://github.com/vandelay87/akli-infrastructure/issues/368)                                     | 2                                  |
| 6 | [Remove the old-Entry fixes, the old store module and the backfill script](https://github.com/vandelay87/akli-infrastructure/issues/369) | 1 (after its production run), 4, 5 |
