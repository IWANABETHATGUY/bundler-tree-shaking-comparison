// Computes each bundler's tree-shaking status for every case and rewrites both
// the summary comparison table (`<!-- comparison:start/end -->`) and the
// per-case status tables (`<!-- status:<id>:start/end -->`) in README.md.
//
// Usage:
//   node scripts/update-readme.mjs            # rewrite README.md
//   node scripts/update-readme.mjs --build    # `pnpm run -r build` first
//   node scripts/update-readme.mjs --check    # exit 1 if README would change (no write)

import fs from "node:fs";

import { BUNDLERS } from "./cases.mjs";
import {
  README_PATH,
  buildAllPackages,
  evaluateAllCases,
  isMainModule,
} from "./evaluate.mjs";
import {
  renderCaseTable as renderTable,
  spliceCaseTable as spliceTable,
  updateAllReadmeTables,
} from "./generate-comparison-table.mjs";

export { renderTable, spliceTable };

const USAGE = `Usage: node scripts/update-readme.mjs [options]

Options:
  --build     Run \`pnpm run -r build\` before evaluating dist outputs
  --check     Exit 1 if README.md is out of date (no write)
  -h, --help  Show this help message
`;

function printSummary(rows) {
  const header = ["case", ...BUNDLERS.map((b) => b.label)];
  console.log(header.join("\t"));
  for (const { id, statuses } of rows) {
    console.log([id, ...BUNDLERS.map((b) => statuses[b.key])].join("\t"));
  }
}

function parseCliArgs(argv) {
  const opts = { build: false, check: false, help: false };
  for (const arg of argv) {
    switch (arg) {
      case "--build":
        opts.build = true;
        break;
      case "--check":
        opts.check = true;
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  if (opts.build) {
    buildAllPackages();
  }

  const current = fs.readFileSync(README_PATH, "utf8");
  const rows = await evaluateAllCases();
  const content = await updateAllReadmeTables(current, rows, {
    filePath: README_PATH,
  });

  printSummary(rows);

  if (content === current) {
    console.log("\nREADME.md is up to date.");
    return;
  }

  if (opts.check) {
    console.error(
      "\nREADME.md is out of date. Run `node scripts/update-readme.mjs` to update it.",
    );
    process.exit(1);
  }

  fs.writeFileSync(README_PATH, content);
  console.log("\nREADME.md updated.");
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
