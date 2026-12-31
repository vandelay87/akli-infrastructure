import { describe, expect, it } from "@jest/globals";

import type { EntriesStore, NewBest, StoredEntry } from "./paper-plane-entries";
import { BOARD } from "./paper-plane-entries";

/** How many Entries an adapter under contract returns per `allEntries` page. */
export const CONTRACT_PAGE_SIZE = 2;

export type EntriesSetup = (
  entries: readonly StoredEntry[],
  newEntryId: () => string,
) => Promise<EntriesStore>;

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

const silhouette = {
  wing: [
    { x: 0, y: 100 },
    { x: 100, y: 180 },
  ],
};

const entry = (
  playerId: string,
  distance: number,
  overrides: Partial<StoredEntry> = {},
): StoredEntry => {
  return {
    playerId,
    entryId: `entry-${playerId}`,
    board: BOARD,
    displayName: `Pilot ${playerId}`,
    design,
    throw: { angle: 10, power: 60, releaseHeight: 140 },
    distance,
    silhouette,
    simulationVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
};

const best = (playerId: string, distance: number, now: string): NewBest => {
  return {
    playerId,
    displayName: `Pilot ${playerId}`,
    design,
    throw: { angle: 12, power: 70, releaseHeight: 150 },
    distance,
    silhouette,
    simulationVersion: 1,
    now,
  };
};

const sequentialIds = (): (() => string) => {
  let next = 0;
  return () => `minted-${++next}`;
};

export const describeEntriesStoreContract = (name: string, setup: EntriesSetup): void => {
  describe(`${name} entries store contract`, () => {
    const store = (entries: readonly StoredEntry[] = []) => setup(entries, sequentialIds());

    describe("putIfBest", () => {
      it("writes a Player's first throw, with a new Entry ID", async () => {
        const entries = await store();

        expect(await entries.putIfBest(best("a", 30, "2026-02-01T00:00:00.000Z"))).toBe(true);

        expect(await entries.getEntry("a")).toEqual({
          playerId: "a",
          entryId: "minted-1",
          board: BOARD,
          displayName: "Pilot a",
          design,
          throw: { angle: 12, power: 70, releaseHeight: 150 },
          distance: 30,
          silhouette,
          simulationVersion: 1,
          createdAt: "2026-02-01T00:00:00.000Z",
          updatedAt: "2026-02-01T00:00:00.000Z",
        });
      });

      it("replaces the Best with a further throw, keeping the Entry ID and creation time", async () => {
        const entries = await store([entry("a", 20)]);

        expect(await entries.putIfBest(best("a", 30, "2026-02-01T00:00:00.000Z"))).toBe(true);

        expect(await entries.getEntry("a")).toMatchObject({
          entryId: "entry-a",
          distance: 30,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-02-01T00:00:00.000Z",
        });
      });

      it.each([
        ["shorter", 10],
        ["equal", 20],
      ])("keeps the Best when a %s throw comes in", async (_, distance) => {
        const entries = await store([entry("a", 20)]);

        expect(await entries.putIfBest(best("a", distance, "2026-02-01T00:00:00.000Z"))).toBe(
          false,
        );

        expect(await entries.getEntry("a")).toEqual(entry("a", 20));
      });
    });

    it("gives Entries at the same distance the same Rank", async () => {
      const entries = await store([entry("a", 50), entry("b", 40), entry("c", 40), entry("d", 30)]);

      expect(
        await Promise.all([50, 40, 30, 60].map((distance) => entries.rankOf(distance))),
      ).toEqual([1, 2, 4, 1]);
    });

    describe("leaderboardSlice", () => {
      it("lists Entries furthest first, with their Entry IDs and public fields", async () => {
        const entries = await store([entry("a", 20), entry("b", 50), entry("c", 30)]);

        expect(await entries.leaderboardSlice(10)).toEqual([
          { playerId: "b", entryId: "entry-b", distance: 50, displayName: "Pilot b", silhouette },
          { playerId: "c", entryId: "entry-c", distance: 30, displayName: "Pilot c", silhouette },
          { playerId: "a", entryId: "entry-a", distance: 20, displayName: "Pilot a", silhouette },
        ]);
      });

      it("continues from one slice to the next, through ties, without repeating or missing an Entry", async () => {
        const entries = await store([
          entry("a", 50),
          entry("b", 40),
          entry("c", 40),
          entry("d", 40),
          entry("e", 10),
        ]);

        const first = await entries.leaderboardSlice(2);
        const last = first[first.length - 1];
        const second = await entries.leaderboardSlice(2, {
          playerId: last.playerId,
          distance: last.distance,
        });
        const end = second[second.length - 1];
        const third = await entries.leaderboardSlice(2, {
          playerId: end.playerId,
          distance: end.distance,
        });
        const rows = [...first, ...second, ...third];

        expect(rows.map((row) => row.distance)).toEqual([50, 40, 40, 40, 10]);
        expect(rows.map((row) => row.entryId).sort()).toEqual([
          "entry-a",
          "entry-b",
          "entry-c",
          "entry-d",
          "entry-e",
        ]);
      });
    });

    it("finds the Player behind an Entry ID, and none behind an unknown one", async () => {
      const entries = await store([entry("a", 20)]);

      expect(await entries.playerIdOfEntry("entry-a")).toBe("a");
      expect(await entries.playerIdOfEntry("entry-unknown")).toBeUndefined();
    });

    describe("rename", () => {
      it("sets the Entry's display name and update time", async () => {
        const entries = await store([entry("a", 20)]);

        expect(await entries.rename("a", "Ace", "2026-02-01T00:00:00.000Z")).toBe(true);

        expect(await entries.getEntry("a")).toEqual(
          entry("a", 20, { displayName: "Ace", updatedAt: "2026-02-01T00:00:00.000Z" }),
        );
      });

      it("returns false and creates nothing for a Player with no Entry", async () => {
        const entries = await store();

        expect(await entries.rename("a", "Ace", "2026-02-01T00:00:00.000Z")).toBe(false);

        expect(await entries.getEntry("a")).toBeUndefined();
      });
    });

    describe("deleteEntry", () => {
      it("removes the Player's Entry and returns it", async () => {
        const entries = await store([entry("a", 20), entry("b", 30)]);

        expect(await entries.deleteEntry("a")).toEqual(entry("a", 20));

        expect(await entries.getEntry("a")).toBeUndefined();
        expect(await entries.getEntry("b")).toEqual(entry("b", 30));
      });

      it("returns none and removes nothing for a Player with no Entry", async () => {
        const entries = await store([entry("b", 30)]);

        expect(await entries.deleteEntry("a")).toBeUndefined();

        expect(await entries.getEntry("b")).toEqual(entry("b", 30));
      });
    });

    describe("rewriteRescored", () => {
      const rescored = {
        distance: 25,
        silhouette: { wing: [{ x: 1, y: 2 }] },
        simulationVersion: 2,
      };

      it("rewrites an unchanged Entry, leaving its update time alone", async () => {
        const entries = await store([entry("a", 20)]);
        const seen = (await entries.getEntry("a"))!;

        expect(await entries.rewriteRescored(seen, rescored)).toBe(true);

        expect(await entries.getEntry("a")).toEqual(entry("a", 20, rescored));
      });

      it("fails once the Player has changed the Entry since it was read", async () => {
        const entries = await store([entry("a", 20)]);
        const seen = (await entries.getEntry("a"))!;
        await entries.rename("a", "Ace", "2026-02-01T00:00:00.000Z");

        expect(await entries.rewriteRescored(seen, rescored)).toBe(false);

        expect(await entries.getEntry("a")).toMatchObject({
          displayName: "Ace",
          distance: 20,
          simulationVersion: 1,
        });
      });
    });

    it("returns every Entry across more than one page", async () => {
      const stored = Array.from({ length: CONTRACT_PAGE_SIZE * 2 + 1 }, (_, i) =>
        entry(`p${i}`, i),
      );
      const entries = await store(stored);

      const pages: StoredEntry[][] = [];
      for await (const page of entries.allEntries()) pages.push(page);

      expect(pages.length).toBeGreaterThan(1);
      expect(pages.flat().sort((a, b) => a.distance - b.distance)).toEqual(stored);
    });

    it("finds no Entry for a Player who has never submitted", async () => {
      const entries = await store([entry("a", 20)]);

      expect(await entries.getEntry("b")).toBeUndefined();
    });
  });
};
