// Shared evaluation, Markdown formatting, and anchor utilities for the
// tree-shaking scripts.
//
// How a status is decided (matches the README methodology):
//   1. Concatenate every JS file a bundler emitted into <bundler>-dist.
//   2. Minify it (terser) — webpack/parcel only drop dead code after a minifier
//      runs; esbuild/rolldown already dropped it during bundling. terser's
//      `compress` removes unused declarations (esbuild's minifier does not).
//   3. A case marker that is absent from the minified output means that dead
//      code was eliminated. A bundler is `success` iff ALL of the case's markers
//      are gone, else `failed`.

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import { minify } from "terser";

import { BUNDLERS, CASES } from "./cases.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "..");
export const README_PATH = path.join(ROOT, "README.md");

/** Build all workspace packages via pnpm. */
export function buildAllPackages({ cwd = ROOT, quietStdout = false } = {}) {
  const log = quietStdout ? console.error : console.log;
  log("Building all packages (pnpm run -r build)...");
  execSync("pnpm run -r build", {
    cwd,
    // When the caller is writing machine-readable output to stdout (e.g. --stdout),
    // send build logs to stderr so stdout stays clean.
    stdio: quietStdout ? ["inherit", 2, 2] : "inherit",
  });
}

/** Read and minify every JS file in a dist dir into one string. */
export async function readMinifiedDist(distPath) {
  if (!fs.existsSync(distPath)) return null;
  const files = fs
    .readdirSync(distPath, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.(js|mjs|cjs)$/.test(d.name))
    .map((d) => path.join(distPath, d.name))
    .sort();
  if (files.length === 0) return null;

  let out = "";
  for (const file of files) {
    const raw = fs.readFileSync(file, "utf8");
    try {
      const res = await minify(raw, {
        compress: true,
        mangle: false,
        module: true,
      });
      out += (res.code ?? raw) + "\n";
    } catch {
      // Some chunk shapes can't be re-minified standalone. Falling back to the
      // raw text is safe: esbuild/rolldown already eliminate dead code during
      // bundling (so the marker is already absent), and only webpack/parcel rely
      // on the minify pass — their outputs minify cleanly.
      out += raw + "\n";
    }
  }
  return out;
}

/** Evaluate one case across all bundlers. */
export async function evaluateCase(
  c,
  { rootDir = ROOT, bundlers = BUNDLERS, onWarning } = {},
) {
  const statuses = {};
  let foundDist = false;
  for (const bundler of bundlers) {
    const distPath = path.join(rootDir, "packages", c.id, bundler.distDir);
    const code = await readMinifiedDist(distPath);
    if (code == null) {
      if (onWarning) {
        onWarning(
          `[warn] ${c.id}: no output in ${bundler.distDir} — marking failed`,
        );
      }
      statuses[bundler.key] = "failed";
      continue;
    }
    foundDist = true;
    const eliminated = c.markers.every((m) => !code.includes(m));
    statuses[bundler.key] = eliminated ? "success" : "failed";
  }
  return { statuses, foundDist };
}

/**
 * Evaluate all configured cases across all bundlers.
 * Returns `Array<{ id, title, statuses }>`.
 */
export async function evaluateAllCases({
  rootDir = ROOT,
  cases = CASES,
  bundlers = BUNDLERS,
  requireAnyDist = true,
} = {}) {
  const rows = [];
  const warnings = [];
  let foundAnyDist = false;

  for (const c of cases) {
    const { statuses, foundDist } = await evaluateCase(c, {
      rootDir,
      bundlers,
      onWarning: (msg) => warnings.push(msg),
    });
    if (foundDist) foundAnyDist = true;
    rows.push({ id: c.id, title: c.title, statuses });
  }

  if (requireAnyDist && cases.length > 0 && bundlers.length > 0 && !foundAnyDist) {
    throw new Error(
      "No bundler build outputs found under packages/*/*-dist. " +
        "Run `pnpm run build` first or pass `--build`.",
    );
  }

  for (const msg of warnings) {
    console.warn(msg);
  }

  return rows;
}

/** Locate and validate a unique start/end HTML comment anchor pair. */
export function findAnchorRange(content, startAnchor, endAnchor, label) {
  const startIdx = content.indexOf(startAnchor);
  const endIdx = content.indexOf(endAnchor);
  if (startIdx === -1 || endIdx === -1) {
    throw new Error(
      `Missing ${label} anchors in README.md. ` +
        `Expected "${startAnchor}" ... "${endAnchor}".`,
    );
  }
  if (endIdx < startIdx) {
    throw new Error(
      `Malformed ${label} anchors in README.md: ` +
        `"${endAnchor}" appears before "${startAnchor}".`,
    );
  }
  if (
    content.indexOf(startAnchor, startIdx + startAnchor.length) !== -1 ||
    content.indexOf(endAnchor, endIdx + endAnchor.length) !== -1
  ) {
    throw new Error(
      `Duplicate ${label} anchors in README.md for "${startAnchor}" ... "${endAnchor}".`,
    );
  }
  return { startIdx, endIdx };
}

/**
 * Replace the content strictly between a unique start/end anchor pair,
 * padded with blank lines to match Prettier's Markdown formatting while
 * preserving all surrounding bytes verbatim.
 */
export function spliceBetweenAnchors(
  content,
  startAnchor,
  endAnchor,
  replacement,
  label,
) {
  const { startIdx, endIdx } = findAnchorRange(
    content,
    startAnchor,
    endAnchor,
    label,
  );
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const normalized = replacement.trim().replace(/\r?\n/g, eol);
  return (
    content.slice(0, startIdx) +
    startAnchor +
    eol +
    eol +
    normalized +
    eol +
    eol +
    content.slice(endIdx)
  );
}

/** Format a Markdown snippet using the repo's Prettier config. */
export async function formatMarkdown(markdown, filePath = README_PATH) {
  const prettierOptions = (await prettier.resolveConfig(filePath)) ?? {};
  return prettier.format(markdown, {
    ...prettierOptions,
    parser: "markdown",
  });
}

/** Return true iff the ESM module at `metaUrl` was invoked directly via Node. */
export function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(fileURLToPath(metaUrl)) ===
      fs.realpathSync(path.resolve(process.argv[1]))
    );
  } catch {
    return fileURLToPath(metaUrl) === path.resolve(process.argv[1]);
  }
}
