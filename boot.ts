/**
 * Extension entry that loads a bundled copy of `src/index.ts`.
 *
 * pi loads extensions through jiti, so a TypeScript source tree costs one
 * transform per file on every start (this package: 121 files, ~5s). Loading the
 * compiled bundle instead keeps the source-first workflow: on each start the
 * newest file under `src/` is compared against the last bundle, and esbuild
 * rebuilds only when the source changed (~30ms). `import.meta.url` in every
 * source file is rewritten to point at the file on disk, so paths into `src/`
 * resolve exactly as they do when loading the source directly.
 *
 * This entry stays `.ts` on purpose: jiti transforms `.ts` and intercepts its
 * dynamic `import()` with the loader's aliases, so the bundle's external peer
 * imports (`@earendil-works/pi-coding-agent`, `pi-tui`, `typebox`) resolve
 * without a local `node_modules`. A `.mjs` entry is native-imported by jiti
 * and skips those aliases, failing in a clean install.
 *
 * Each rebuild writes a fresh timestamped filename: jiti normalizes dynamic
 * import specifiers by stripping query strings, so `?v=<mtime>` keeps returning
 * the cached module. A new path is the cache bust.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const root = dirname(fileURLToPath(import.meta.url));
const srcDir = join(root, "src");
const distDir = join(root, "dist");
const BUNDLE_PATTERN = /^pi-bundle\..+\.js$/;

interface Bundle {
  path: string;
  mtime: number;
}

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(full));
    else if (entry.name.endsWith(".ts")) newest = Math.max(newest, statSync(full).mtimeMs);
  }
  return newest;
}

function listBundles(): Bundle[] {
  try {
    return readdirSync(distDir)
      .filter((name) => BUNDLE_PATTERN.test(name))
      .map((name) => {
        const path = join(distDir, name);
        return { path, mtime: statSync(path).mtimeMs };
      });
  } catch {
    return [];
  }
}

function newestBundle(): Bundle | null {
  const bundles = listBundles();
  bundles.sort((a, b) => b.mtime - a.mtime);
  return bundles[0] ?? null;
}

function bundleIsFresh(bundle: Bundle | null): boolean {
  return bundle !== null && bundle.mtime >= newestMtime(srcDir);
}

async function buildBundle(): Promise<string> {
  const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
  mkdirSync(distDir, { recursive: true });
  let stamp = Date.now();
  while (existsSync(join(distDir, `pi-bundle.${String(stamp)}.js`))) stamp += 1;
  const outfile = join(distDir, `pi-bundle.${String(stamp)}.js`);
  const outDir = dirname(outfile);
  await build({
    absWorkingDir: root,
    entryPoints: [join(srcDir, "index.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    logLevel: "warning",
    plugins: [
      {
        name: "keep-source-url",
        setup(esbuild) {
          esbuild.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, (args) => {
            const source = readFileSync(args.path, "utf8");
            if (!source.includes("import.meta.url")) {
              return { contents: source, loader: "ts" };
            }
            const rel = relative(outDir, args.path).split(sep).join("/");
            const url = `new URL(${JSON.stringify(rel)}, import.meta.url).href`;
            return { contents: source.replaceAll("import.meta.url", url), loader: "ts" };
          });
        },
      },
    ],
  });
  // dist/ keeps one bundle: drop the older timestamped files and any legacy name.
  for (const name of readdirSync(distDir)) {
    if (!name.startsWith("pi-bundle") || !name.endsWith(".js")) continue;
    const path = join(distDir, name);
    if (path !== outfile) rmSync(path, { force: true });
  }
  return outfile;
}

async function resolveBundle(): Promise<string> {
  const current = newestBundle();
  if (bundleIsFresh(current)) return current.path;
  return buildBundle();
}

export default async function extension(pi: ExtensionAPI): Promise<void> {
  const bundlePath = await resolveBundle();
  const mod = (await import(pathToFileURL(bundlePath).href)) as {
    default: (pi: ExtensionAPI) => void;
  };
  mod.default(pi);
}
