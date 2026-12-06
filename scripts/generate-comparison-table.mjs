// Generates the summary comparison table comparing all bundlers across every
// tree-shaking case and splices it into README.md between
// `<!-- comparison:start -->` and `<!-- comparison:end -->`.
//
// By default (or with `--from-readme`), statuses are derived from the per-case
// `<!-- status:<id>:start/end -->` tables already in README.md, and only the
// comparison block is checked/rewritten (surrounding README bytes are kept
// intact). When evaluating build outputs (`--build` or `--from-dist`) against
// README.md, both the comparison table and all per-case tables are updated or
// checked together so README.md can never contain conflicting results.
//
// Usage:
//   node scripts/generate-comparison-table.mjs               # derive from README per-case tables & update comparison block
//   node scripts/generate-comparison-table.mjs --check       # exit 1 if comparison block is out of sync with per-case tables
//   node scripts/generate-comparison-table.mjs --from-readme # explicit alias for default README-derived mode
//   node scripts/generate-comparison-table.mjs --from-dist   # evaluate dist outputs & sync both comparison and per-case tables
//   node scripts/generate-comparison-table.mjs --build       # `pnpm run -r build` first, then sync both tables (or print with --stdout)
//   node scripts/generate-comparison-table.mjs --stdout      # print formatted Markdown comparison table to stdout (no write)

import fs from "node:fs";

import { BUNDLERS, CASES } from "./cases.mjs";
import {
  README_PATH,
  ROOT,
  buildAllPackages,
  evaluateAllCases,
  findAnchorRange,
  formatMarkdown,
  isMainModule,
  spliceBetweenAnchors,
} from "./evaluate.mjs";

export const COMPARISON_START = "<!-- comparison:start -->";
export const COMPARISON_END = "<!-- comparison:end -->";

const STATUS_SYMBOLS = {
  success: "✅",
  failed: "❌",
};

const USAGE = `Usage: node scripts/generate-comparison-table.mjs [options]

Options:
  --from-readme  Derive statuses from the per-case tables in README.md (default)
  --from-dist    Evaluate built packages/*/*-dist outputs (syncs both overview and per-case tables)
  --build        Run \`pnpm run -r build\` before evaluating dist outputs
  --check        Exit 1 if README.md is out of date (no write)
  --stdout       Print the formatted Markdown comparison table to stdout
  -h, --help     Show this help message
`;

/** Convert a Markdown heading into the anchor slug GitHub generates. */
export function toGithubSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

/** Escape characters that would break a Markdown link inside a GFM table cell. */
export function escapeTableLinkText(text) {
  return text.replace(/[\\|[\]]/g, "\\$&");
}

/**
 * Render the Markdown comparison table for all evaluated cases.
 * `rows` is an array of `{ id, title, statuses }`.
 */
export function renderComparisonTable(rows, bundlers = BUNDLERS) {
  const header = ["Case", ...bundlers.map((b) => b.label)];
  const separator = ["---", ...bundlers.map(() => ":---:")];

  const totals = Object.fromEntries(bundlers.map((b) => [b.key, 0]));
  const slugCounts = new Map();
  const bodyLines = [];

  for (const row of rows) {
    const baseSlug = toGithubSlug(row.title);
    const seen = slugCounts.get(baseSlug) ?? 0;
    slugCounts.set(baseSlug, seen + 1);
    const slug = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;

    const cells = bundlers.map((b) => {
      const status = row.statuses[b.key];
      if (!(status in STATUS_SYMBOLS)) {
        throw new Error(
          `Invalid status "${status}" for case "${row.id}" and bundler "${b.key}". ` +
            `Expected "success" or "failed".`,
        );
      }
      if (status === "success") {
        totals[b.key] += 1;
      }
      return STATUS_SYMBOLS[status];
    });

    const link = `[${escapeTableLinkText(row.title)}](#${slug})`;
    bodyLines.push(`| ${[link, ...cells].join(" | ")} |`);
  }

  const totalRow = [
    "**Total**",
    ...bundlers.map((b) => `**${totals[b.key]} / ${rows.length}**`),
  ];

  return [
    `| ${header.join(" | ")} |`,
    `| ${separator.join(" | ")} |`,
    ...bodyLines,
    `| ${totalRow.join(" | ")} |`,
  ].join("\n");
}

/** Render one per-case Markdown status table. */
export function renderCaseTable(statuses, bundlers = BUNDLERS) {
  const lines = [
    "| Title | Status |",
    "| -------- | ------- |",
    ...bundlers.map((b) => {
      const status = statuses[b.key];
      if (!(status in STATUS_SYMBOLS)) {
        throw new Error(
          `Invalid status "${status}" for bundler "${b.key}". ` +
            `Expected "success" or "failed".`,
        );
      }
      return `| ${b.label} | ${status} |`;
    }),
  ];
  return lines.join("\n");
}

/** Splice the rendered comparison table between the comparison anchors. */
export function spliceComparisonTable(content, table) {
  return spliceBetweenAnchors(
    content,
    COMPARISON_START,
    COMPARISON_END,
    table,
    "comparison",
  );
}

/** Splice one per-case status table between its anchors. */
export function spliceCaseTable(content, id, table) {
  return spliceBetweenAnchors(
    content,
    `<!-- status:${id}:start -->`,
    `<!-- status:${id}:end -->`,
    table,
    `status (${id})`,
  );
}

/**
 * Format only the comparison table with Prettier and splice it into `content`,
 * preserving all surrounding bytes verbatim.
 */
export async function updateComparisonSection(
  content,
  rows,
  { bundlers = BUNDLERS, filePath = README_PATH } = {},
) {
  const formattedTable = await formatMarkdown(
    renderComparisonTable(rows, bundlers),
    filePath,
  );
  return spliceComparisonTable(content, formattedTable);
}

/**
 * Format and splice both the comparison table and every per-case status table
 * into `content` from a single set of `rows`, preserving all surrounding bytes.
 */
export async function updateAllReadmeTables(
  content,
  rows,
  { bundlers = BUNDLERS, filePath = README_PATH } = {},
) {
  let updated = await updateComparisonSection(content, rows, {
    bundlers,
    filePath,
  });
  for (const row of rows) {
    const formattedCaseTable = await formatMarkdown(
      renderCaseTable(row.statuses, bundlers),
      filePath,
    );
    updated = spliceCaseTable(updated, row.id, formattedCaseTable);
  }
  return updated;
}

/**
 * Parse per-case bundler statuses from existing `<!-- status:<id>:start/end -->`
 * tables in README.md.
 */
export function parseReadmeStatuses(
  content,
  { cases = CASES, bundlers = BUNDLERS } = {},
) {
  const bundlerByName = new Map();
  for (const b of bundlers) {
    bundlerByName.set(b.label, b.key);
    bundlerByName.set(b.key, b.key);
  }

  const rows = [];
  for (const c of cases) {
    const start = `<!-- status:${c.id}:start -->`;
    const end = `<!-- status:${c.id}:end -->`;
    const { startIdx, endIdx } = findAnchorRange(
      content,
      start,
      end,
      `status (${c.id})`,
    );
    const section = content.slice(startIdx + start.length, endIdx);
    const tableLines = section
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("|") && line.endsWith("|"));

    if (tableLines.length < 3) {
      throw new Error(
        `Malformed status table for "${c.id}" in README.md: expected header, separator, and bundler rows.`,
      );
    }

    const separatorLine = tableLines[1];
    if (!/^\|(?:\s*:?-+:?\s*\|)+$/.test(separatorLine)) {
      throw new Error(
        `Malformed status table separator for "${c.id}" in README.md: "${separatorLine}".`,
      );
    }

    const statuses = {};
    for (const line of tableLines.slice(2)) {
      const cells = line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim());
      if (cells.length !== 2) {
        throw new Error(
          `Unexpected column count in status table for "${c.id}": "${line}".`,
        );
      }
      const [name, status] = cells;
      const key = bundlerByName.get(name);
      if (!key) {
        throw new Error(
          `Unknown bundler "${name}" in status table for "${c.id}".`,
        );
      }
      if (key in statuses) {
        throw new Error(
          `Duplicate bundler "${name}" in status table for "${c.id}".`,
        );
      }
      if (!(status in STATUS_SYMBOLS)) {
        throw new Error(
          `Invalid status "${status}" for "${c.id}" (${name}) in README.md.`,
        );
      }
      statuses[key] = status;
    }

    const missing = bundlers
      .filter((b) => !(b.key in statuses))
      .map((b) => b.label);
    if (missing.length > 0) {
      throw new Error(
        `Missing bundler status(es) [${missing.join(", ")}] for "${c.id}" in README.md.`,
      );
    }

    rows.push({ id: c.id, title: c.title, statuses });
  }

  return rows;
}

/** Parse and validate CLI flags. */
export function parseCliArgs(argv) {
  const opts = {
    build: false,
    fromDist: false,
    fromReadme: false,
    check: false,
    stdout: false,
    help: false,
  };

  for (const arg of argv) {
    switch (arg) {
      case "--build":
        opts.build = true;
        break;
      case "--from-dist":
        opts.fromDist = true;
        break;
      case "--from-readme":
        opts.fromReadme = true;
        break;
      case "--check":
        opts.check = true;
        break;
      case "--stdout":
        opts.stdout = true;
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (opts.fromReadme && (opts.build || opts.fromDist)) {
    throw new Error(
      "Option --from-readme cannot be used together with --build or --from-dist.",
    );
  }
  if (opts.check && opts.stdout) {
    throw new Error("Options --check and --stdout cannot be used together.");
  }

  return opts;
}

/** Execute the comparison table CLI with injectable paths/streams for testing. */
export async function runComparisonCli(
  argv = process.argv.slice(2),
  {
    rootDir = ROOT,
    readmePath = README_PATH,
    cases = CASES,
    bundlers = BUNDLERS,
    stdoutStream = process.stdout,
    log = console.log,
    error = console.error,
  } = {},
) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    stdoutStream.write(USAGE);
    return { exitCode: 0, updated: false };
  }

  const useDist = opts.build || opts.fromDist;

  if (opts.build) {
    buildAllPackages({ cwd: rootDir, quietStdout: opts.stdout });
  }

  const currentReadme =
    !useDist || !opts.stdout ? fs.readFileSync(readmePath, "utf8") : null;

  const rows = useDist
    ? await evaluateAllCases({ rootDir, cases, bundlers })
    : parseReadmeStatuses(currentReadme, { cases, bundlers });

  if (opts.stdout) {
    const formattedTable = await formatMarkdown(
      renderComparisonTable(rows, bundlers),
      readmePath,
    );
    stdoutStream.write(formattedTable);
    return { exitCode: 0, updated: false };
  }

  const updated = useDist
    ? await updateAllReadmeTables(currentReadme, rows, {
        bundlers,
        filePath: readmePath,
      })
    : await updateComparisonSection(currentReadme, rows, {
        bundlers,
        filePath: readmePath,
      });

  if (updated === currentReadme) {
    log(
      useDist
        ? "README.md comparison and status tables are up to date."
        : "README.md comparison table is up to date.",
    );
    return { exitCode: 0, updated: false };
  }

  if (opts.check) {
    if (useDist) {
      error(
        "README.md comparison and status tables are out of date. " +
          "Run `node scripts/generate-comparison-table.mjs --build` (or `node scripts/update-readme.mjs`) to update them.",
      );
    } else {
      error(
        "README.md comparison table is out of date. " +
          "Run `node scripts/generate-comparison-table.mjs` to update it.",
      );
    }
    return { exitCode: 1, updated: false };
  }

  fs.writeFileSync(readmePath, updated);
  log(
    useDist
      ? "README.md comparison and status tables updated."
      : "README.md comparison table updated.",
  );
  return { exitCode: 0, updated: true };
}

export { formatMarkdown };

if (isMainModule(import.meta.url)) {
  runComparisonCli()
    .then(({ exitCode }) => {
      if (exitCode !== 0) process.exit(exitCode);
    })
    .catch((err) => {
      console.error(err.message ?? err);
      process.exit(1);
    });
}
