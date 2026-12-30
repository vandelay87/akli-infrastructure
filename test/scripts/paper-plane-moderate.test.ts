import { describe, expect, it } from "@jest/globals";

import type { StoredEntry } from "../../functions/paper-plane/paper-plane-entries";
import { createInMemoryEntriesStore } from "../../functions/paper-plane/paper-plane-entries-memory";
import { moderate } from "../../scripts/paper-plane-moderate";

const NOW = "2026-12-01T12:00:00.000Z";

const entry = (playerId: string, displayName: string, distance: number): StoredEntry => ({
  playerId,
  entryId: `entry-${playerId}`,
  board: "all",
  displayName,
  design: { wing: [], noseFolds: 0, elevatorBend: 0, wingtipFold: 0 },
  throw: { angle: 10, power: 60, releaseHeight: 140 },
  distance,
  silhouette: { wing: [] },
  simulationVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const setup = (...stored: StoredEntry[]) => {
  const entries = createInMemoryEntriesStore({ entries: stored });
  const run = (...args: string[]) => moderate(args, { entries, now: () => NOW });
  return { entries, run };
};

describe("delete", () => {
  it("removes the entry of the given player and says whose it was", async () => {
    const { entries, run } = setup(entry("p1", "Rude Name", 42.5), entry("p2", "Ace", 30));

    const result = await run("delete", "p1");

    expect(result.code).toBe(0);
    expect(result.message).toContain("Rude Name");
    expect(result.message).toContain("42.5");
    expect(await entries.getEntry("p1")).toBeUndefined();
    expect(await entries.getEntry("p2")).toEqual(entry("p2", "Ace", 30));
  });

  it("fails and changes nothing when the player has no entry", async () => {
    const { entries, run } = setup(entry("p2", "Ace", 30));

    const result = await run("delete", "nobody");

    expect(result.code).toBe(1);
    expect(result.message).toContain("nobody");
    expect(await entries.getEntry("p2")).toEqual(entry("p2", "Ace", 30));
  });
});

describe("rename", () => {
  it("sets the display name the way the API stores it, trimmed, and stamps the update", async () => {
    const { entries, run } = setup(entry("p1", "Rude Name", 42.5));

    const result = await run("rename", "p1", "  Pilot", "One  ");

    expect(result.code).toBe(0);
    expect(result.message).toContain("Pilot One");
    expect(await entries.getEntry("p1")).toMatchObject({
      displayName: "Pilot One",
      updatedAt: NOW,
      distance: 42.5,
    });
  });

  it.each([
    ["too short", ["Al"], "at least 3"],
    ["blocked", ["sh1t", "head"], "not allowed"],
    ["invalid characters", ["Pilot!"], "letters, numbers"],
    ["missing", [], "Choose a display name"],
  ])(
    "refuses a name the API would refuse (%s) and changes nothing",
    async (_why, words, problem) => {
      const { entries, run } = setup(entry("p1", "Rude Name", 42.5));

      const result = await run("rename", "p1", ...words);

      expect(result.code).toBe(1);
      expect(result.message).toContain(problem);
      expect(await entries.getEntry("p1")).toEqual(entry("p1", "Rude Name", 42.5));
    },
  );

  it("fails and creates nothing when the player has no entry", async () => {
    const { entries, run } = setup();

    const result = await run("rename", "nobody", "Pilot One");

    expect(result.code).toBe(1);
    expect(result.message).toContain("nobody");
    expect(await entries.getEntry("nobody")).toBeUndefined();
  });
});

describe("usage", () => {
  it.each([
    ["no command", []],
    ["an unknown command", ["remove", "p1"]],
    ["delete without a player ID", ["delete"]],
    ["rename without a player ID", ["rename"]],
    ["delete with extra arguments", ["delete", "p1", "p2"]],
  ])("prints usage and changes nothing given %s", async (_why, args) => {
    const { entries, run } = setup(entry("p1", "Rude Name", 42.5));

    const result = await run(...args);

    expect(result.code).toBe(2);
    expect(result.message).toContain("Usage");
    expect(await entries.getEntry("p1")).toEqual(entry("p1", "Rude Name", 42.5));
  });
});
