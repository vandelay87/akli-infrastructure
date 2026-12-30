import * as fs from "fs";
import * as path from "path";

import { build } from "esbuild";
import { zipSync } from "fflate";

import { isObject } from "./guards";

const FUNCTIONS_DIR = __dirname;
const REPO_ROOT = path.join(FUNCTIONS_DIR, "..");

type FunctionSource = {
  entry: string;
  // Packages that ship unbundled in the zip's node_modules.
  nodeModules?: string[];
};

// The functions Terraform deploys, by zip name. Each zip holds the bundle as
// index.js, so every function's handler setting is `index.handler`. The SSR
// function isn't here: personal-website ships its code.
const FUNCTIONS: Record<string, FunctionSource> = {
  "auth-admin-handler": { entry: "auth/auth-admin-handler.ts" },
  "auth-handler": { entry: "auth/auth-handler.ts" },
  "image-resizer": { entry: "recipes/image-resizer.ts", nodeModules: ["sharp"] },
  "paper-plane-handler": { entry: "paper-plane/paper-plane-handler.ts" },
  "paper-plane-rescore": { entry: "paper-plane/paper-plane-rescore.ts" },
  "pokedex-handler": { entry: "pokedex/pokedex-handler.ts" },
  "recipe-handler": { entry: "recipes/recipe-handler.ts" },
  "recipe-image-cleanup": { entry: "recipes/recipe-image-cleanup.ts" },
  "recipe-image-handler": { entry: "recipes/recipe-image-handler.ts" },
};

// A fixed mtime, so a zip only changes when its contents do. Built from local
// date parts because zip timestamps are local time: the stored fields are
// 1980-01-01 00:00 whatever the machine's time zone.
const FIXED_MTIME = new Date(1980, 0, 1);

type Files = Record<string, Uint8Array>;

const bundle = async (entry: string, unbundled: string[]): Promise<Files> => {
  const result = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [path.join(FUNCTIONS_DIR, entry)],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    // The Node 24 runtime ships the AWS SDK v3. Packages with native binaries
    // (sharp) can't be bundled: they ship as node_modules beside the bundle.
    external: ["@aws-sdk/*", ...unbundled],
    outfile: "index.js",
    write: false,
    logLevel: "warning",
  });
  return { "index.js": result.outputFiles[0].contents };
};

// Finds a package the way Node would from `fromDir`: the nearest
// node_modules/<name> going up. Under pnpm a package's own dependencies sit
// beside it, so resolving from its real path finds the right versions.
const findPackageDir = (fromDir: string, name: string): string | undefined => {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) return undefined;
  }
};

// sharp's optional dependencies are one native package per platform. pnpm's
// supportedArchitectures (pnpm-workspace.yaml) installs the linux-arm64 ones
// next to the host's; only those go to Lambda.
const isOtherPlatformBinary = (pkgName: string) =>
  pkgName.startsWith("@img/sharp-") && !/-linux-arm64$/.test(pkgName);

const listFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory()
      ? listFiles(full).map((file) => path.join(entry.name, file))
      : [entry.name];
  });

const dependencyNames = (
  pkg: unknown,
  field: "dependencies" | "optionalDependencies",
): string[] => {
  const deps = isObject(pkg) ? pkg[field] : undefined;
  return isObject(deps) ? Object.keys(deps) : [];
};

// Collects a package and everything it needs at runtime as node_modules/**
// files, so it can sit beside a bundle that leaves it external.
const packageFiles = (name: string): Files => {
  const files: Files = {};
  const visit = (pkgName: string, fromDir: string, optional: boolean) => {
    if (optional && isOtherPlatformBinary(pkgName)) return;
    const pkgDir = findPackageDir(fromDir, pkgName);
    if (!pkgDir) {
      if (optional) return;
      throw new Error(`Cannot find ${pkgName} from ${fromDir}`);
    }
    const prefix = `node_modules/${pkgName}/`;
    if (`${prefix}package.json` in files) return;
    for (const file of listFiles(pkgDir)) {
      files[prefix + file.split(path.sep).join("/")] = fs.readFileSync(path.join(pkgDir, file));
    }
    const pkg: unknown = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf-8"));
    for (const dep of dependencyNames(pkg, "dependencies")) visit(dep, pkgDir, false);
    for (const dep of dependencyNames(pkg, "optionalDependencies")) visit(dep, pkgDir, true);
  };
  visit(name, REPO_ROOT, false);
  return files;
};

const zip = (files: Files): Uint8Array => {
  const sorted = Object.keys(files).sort();
  return zipSync(
    Object.fromEntries(sorted.map((name) => [name, [files[name], { mtime: FIXED_MTIME }]])),
    { level: 9 },
  );
};

export const buildFunctions = async ({ outDir }: { outDir: string }): Promise<string[]> => {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  return Promise.all(
    Object.entries(FUNCTIONS).map(async ([name, source]) => {
      const unbundled = source.nodeModules ?? [];
      const files = unbundled
        .map(packageFiles)
        .reduce<Files>((all, more) => ({ ...all, ...more }), await bundle(source.entry, unbundled));
      const zipPath = path.join(outDir, `${name}.zip`);
      fs.writeFileSync(zipPath, zip(files));
      return zipPath;
    }),
  );
};

// `pnpm build` writes to functions/dist/; an argument picks another directory.
if (require.main === module) {
  const outDir = path.resolve(process.argv[2] ?? path.join(FUNCTIONS_DIR, "dist"));
  buildFunctions({ outDir }).then(
    (zips) =>
      console.log(
        `Built ${zips.length} functions to ${path.relative(process.cwd(), outDir) || "."}`,
      ),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
