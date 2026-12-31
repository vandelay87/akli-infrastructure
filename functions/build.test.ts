import { execFileSync } from "child_process";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import * as vm from "vm";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { unzipSync } from "fflate";

import { buildFunctions } from "./build";

const repoRoot = path.join(__dirname, "..");
const repoRequire = createRequire(path.join(repoRoot, "package.json"));

const FUNCTION_NAMES = [
  "auth-admin-handler",
  "auth-handler",
  "image-resizer",
  "paper-plane-handler",
  "paper-plane-rescore",
  "pokedex-handler",
  "recipe-handler",
  "recipe-image-cleanup",
  "recipe-image-handler",
];

// Runs a bundle's index.js and returns its exports. The AWS SDK is left out
// of the bundles (the runtime provides it), so it resolves from this repo.
// sharp's native binary is linux-arm64 only, so it can't load on the machine
// running the tests: stub it, since only the handler export is under test.
const loadBundle = (source: string): Record<string, unknown> => {
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const requireForBundle = (id: string): unknown => (id === "sharp" ? {} : repoRequire(id));
  const run = vm.compileFunction(source, ["module", "exports", "require"]);
  Reflect.apply(run, undefined, [module, module.exports, requireForBundle]);
  return module.exports;
};

describe("buildFunctions", () => {
  let outDir: string;

  beforeAll(async () => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "functions-"));
    await buildFunctions({ outDir });
  }, 120_000);

  afterAll(() => fs.rmSync(outDir, { recursive: true, force: true }));

  const readZip = (name: string) => unzipSync(fs.readFileSync(path.join(outDir, `${name}.zip`)));

  it("writes one zip per function", () => {
    expect(fs.readdirSync(outDir).sort()).toEqual(FUNCTION_NAMES.map((name) => `${name}.zip`));
  });

  it.each(FUNCTION_NAMES)("%s zip exports a handler from index.js", (name) => {
    const index = readZip(name)["index.js"];
    expect(index).toBeDefined();
    expect(typeof loadBundle(Buffer.from(index).toString("utf-8")).handler).toBe("function");
  });

  it("ships sharp and its linux-arm64 binary inside the image resizer's zip", () => {
    const entries = Object.keys(readZip("image-resizer"));
    expect(entries).toContain("node_modules/sharp/package.json");
    const has = (pattern: RegExp) => entries.some((entry) => pattern.test(entry));
    expect(
      has(/^node_modules\/@img\/sharp-linux-arm64\/lib\/sharp-linux-arm64[-.\d]*\.node$/),
    ).toBe(true);
    expect(has(/^node_modules\/@img\/sharp-libvips-linux-arm64\/lib\/libvips-cpp\.so/)).toBe(true);
  });

  // A separate process, because zip timestamps are local time and Jest
  // sandboxes process.env, so TZ can't be changed inside the test.
  it("builds byte-identical zips again, even in another time zone", () => {
    const againDir = fs.mkdtempSync(path.join(os.tmpdir(), "functions-again-"));
    try {
      execFileSync(
        path.join(repoRoot, "node_modules", ".bin", "ts-node"),
        [path.join(__dirname, "build.ts"), againDir],
        {
          cwd: repoRoot,
          env: { ...process.env, TZ: "Pacific/Kiritimati" },
        },
      );
      for (const name of FUNCTION_NAMES) {
        const first = fs.readFileSync(path.join(outDir, `${name}.zip`));
        const again = fs.readFileSync(path.join(againDir, `${name}.zip`));
        expect(again.equals(first)).toBe(true);
      }
    } finally {
      fs.rmSync(againDir, { recursive: true, force: true });
    }
  }, 120_000);

  it("leaves other platforms’ sharp binaries out", () => {
    const entries = Object.keys(readZip("image-resizer"));
    const binaries = entries
      .filter((entry) => entry.startsWith("node_modules/@img/sharp-"))
      .map((entry) => entry.split("/")[2]);
    expect([...new Set(binaries)].sort()).toEqual([
      "sharp-libvips-linux-arm64",
      "sharp-linux-arm64",
    ]);
  });
});
