import {
  CALM_CONDITIONS,
  deriveSilhouette,
  SIMULATION_VERSION,
  simulateFlight,
} from "@akli-dev/paper-plane";
import { describe, expect, it } from "@jest/globals";

import type { EntriesStore, StoredEntry } from "./paper-plane-entries";
import { createInMemoryEntriesStore } from "./paper-plane-entries-memory";
import { createRescore } from "./paper-plane-rescore";

// A rectangular half-wing: 100 mm out from the body, 80 mm chord.
const design = {
  wing: [
    { x: 0, y: 100 },
    { x: 100, y: 100 },
    { x: 100, y: 180 },
    { x: 0, y: 180 },
  ],
  noseFolds: 2,
  elevatorBend: 2,
  wingtipFold: 0,
};

const thrown = { angle: 10, power: 60, releaseHeight: 140 };

const entry = (playerId: string, overrides: Partial<StoredEntry> = {}): StoredEntry => {
  return {
    playerId,
    entryId: `entry-${playerId}`,
    board: "all",
    displayName: `Pilot ${playerId}`,
    design,
    throw: thrown,
    distance: 1,
    silhouette: { wing: [] },
    simulationVersion: SIMULATION_VERSION - 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
};

/** Counts the Rescore writes that land, so a run that changes nothing can show it. */
const countingWrites = (store: EntriesStore) => {
  const writes: string[] = [];
  const counted: EntriesStore = {
    ...store,
    async rewriteRescored(seen, rescored) {
      const written = await store.rewriteRescored(seen, rescored);
      if (written) writes.push(seen.playerId);
      return written;
    },
  };
  return { store: counted, writes };
};

describe("paper-plane rescore", () => {
  it("re-flies an Entry under the current physics and rewrites its distance, silhouette and simulation version", async () => {
    const entries = createInMemoryEntriesStore({ entries: [entry("a")] });

    await createRescore(entries).rescoreAll();

    expect(entries.entries.get("a")).toMatchObject({
      distance: simulateFlight(design, thrown, CALM_CONDITIONS).distance,
      silhouette: deriveSilhouette(design),
      simulationVersion: SIMULATION_VERSION,
    });
  });

  it("is idempotent: a second run leaves every Entry as the first left it, writing nothing", async () => {
    const entries = createInMemoryEntriesStore({
      entries: [
        entry("a"),
        entry("b", { throw: { angle: 20, power: 90, releaseHeight: 180 } }),
        entry("c", { simulationVersion: SIMULATION_VERSION }),
      ],
    });
    await createRescore(entries).rescoreAll();
    const afterFirst = structuredClone([...entries.entries.entries()]);
    const { store, writes } = countingWrites(entries);

    await createRescore(store).rescoreAll();

    expect([...entries.entries.entries()]).toEqual(afterFirst);
    expect(writes).toEqual([]);
  });

  it("rescores every Entry when there are more than one page holds", async () => {
    const playerIds = Array.from({ length: 25 }, (_, i) => `p${String(i).padStart(2, "0")}`);
    const entries = createInMemoryEntriesStore({
      entries: playerIds.map((id) => entry(id)),
      pageSize: 10,
    });

    await createRescore(entries).rescoreAll();

    expect([...entries.entries.values()].map((stored) => stored.simulationVersion)).toEqual(
      playerIds.map(() => SIMULATION_VERSION),
    );
  });

  it("never overwrites a Player's rename that lands mid-Rescore, and still rescores the Entry", async () => {
    const entries = createInMemoryEntriesStore({ entries: [entry("a")] });
    let renamed = false;
    const renamingFirst: EntriesStore = {
      ...entries,
      async rewriteRescored(seen, rescored) {
        if (!renamed) {
          renamed = true;
          await entries.rename("a", "Renamed", "2026-06-01T00:00:00.000Z");
        }
        return entries.rewriteRescored(seen, rescored);
      },
    };

    await createRescore(renamingFirst).rescoreAll();

    expect(entries.entries.get("a")).toMatchObject({
      displayName: "Renamed",
      updatedAt: "2026-06-01T00:00:00.000Z",
      distance: simulateFlight(design, thrown, CALM_CONDITIONS).distance,
      simulationVersion: SIMULATION_VERSION,
    });
  });

  it("gives up on an Entry its Player keeps changing", async () => {
    const entries = createInMemoryEntriesStore({ entries: [entry("a")] });
    let renames = 0;
    const alwaysRenaming: EntriesStore = {
      ...entries,
      async rewriteRescored(seen, rescored) {
        await entries.rename("a", "Renamed", `2026-06-01T00:00:0${renames++}.000Z`);
        return entries.rewriteRescored(seen, rescored);
      },
    };

    await expect(createRescore(alwaysRenaming).rescoreAll()).rejects.toThrow("kept changing");

    expect(entries.entries.get("a")?.simulationVersion).toBe(SIMULATION_VERSION - 1);
  });
});
