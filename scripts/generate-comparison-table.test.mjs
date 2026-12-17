import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { BUNDLERS, CASES } from "./cases.mjs";
import {
  README_PATH,
  ROOT,
  evaluateAllCases,
  spliceBetweenAnchors,
} from "./evaluate.mjs";
import {
  COMPARISON_END,
  COMPARISON_START,
  escapeTableLinkText,
  parseCliArgs,
  parseReadmeStatuses,
  renderCaseTable,
  renderComparisonTable,
  runComparisonCli,
  spliceComparisonTable,
  toGithubSlug,
  updateAllReadmeTables,
  updateComparisonSection,
} from "./generate-comparison-table.mjs";

const SCRIPT_PATH = path.join(ROOT, "scripts", "generate-comparison-table.mjs");

describe("toGithubSlug", () => {
  it("generates GitHub-compatible slugs for all case titles", () => {
    assert.equal(toGithubSlug("basic"), "basic");
    assert.equal(
      toGithubSlug("basic with inner module ref"),
      "basic-with-inner-module-ref",
    );
    assert.equal(
      toGithubSlug("Nested barrel exports optimization"),
      "nested-barrel-exports-optimization",
    );
    assert.equal(
      toGithubSlug("Interop esm <- commonjs"),
      "interop-esm---commonjs",
    );
    assert.equal(toGithubSlug("commonjs <- commonjs"), "commonjs---commonjs");
    assert.equal(
      toGithubSlug("Interop commonjs <- esm"),
      "interop-commonjs---esm",
    );
  });

  it("preserves underscores and strips punctuation", () => {
    assert.equal(
      toGithubSlug("  foo_bar: baz! (qux)  "),
      "foo_bar-baz-qux",
    );
  });
});

describe("escapeTableLinkText", () => {
  it("escapes backslashes, pipes, and square brackets", () => {
    assert.equal(escapeTableLinkText("a | [b] \\ c"), "a \\| \\[b\\] \\\\ c");
    assert.equal(
      escapeTableLinkText("Interop esm <- commonjs"),
      "Interop esm <- commonjs",
    );
  });
});

describe("renderComparisonTable & renderCaseTable", () => {
  it("renders links, status icons, and a totals row", () => {
    const rows = [
      {
        id: "basic",
        title: "basic",
        statuses: {
          esbuild: "success",
          webpack: "success",
          parcel: "success",
          rolldown: "success",
          bun: "success",
        },
      },
      {
        id: "interop-commonjs-esm",
        title: "Interop commonjs <- esm",
        statuses: {
          esbuild: "failed",
          webpack: "success",
          parcel: "success",
          rolldown: "failed",
          bun: "failed",
        },
      },
    ];

    const table = renderComparisonTable(rows, BUNDLERS);
    assert.equal(
      table,
      [
        "| Case | esbuild | webpack | parcel | rolldown | bun |",
        "| --- | :---: | :---: | :---: | :---: | :---: |",
        "| [basic](#basic) | ✅ | ✅ | ✅ | ✅ | ✅ |",
        "| [Interop commonjs <- esm](#interop-commonjs---esm) | ❌ | ✅ | ✅ | ❌ | ❌ |",
        "| **Total** | **1 / 2** | **2 / 2** | **2 / 2** | **1 / 2** | **1 / 2** |",
      ].join("\n"),
    );
  });

  it("deduplicates repeated heading slugs like GitHub", () => {
    const rows = [
      {
        id: "dup-1",
        title: "Same Title",
        statuses: { esbuild: "success" },
      },
      {
        id: "dup-2",
        title: "Same Title",
        statuses: { esbuild: "failed" },
      },
    ];
    const bundlers = [{ key: "esbuild", label: "esbuild", distDir: "esbuild-dist" }];
    const table = renderComparisonTable(rows, bundlers);
    assert.match(table, /\[Same Title\]\(#same-title\)/);
    assert.match(table, /\[Same Title\]\(#same-title-1\)/);
  });

  it("rejects unknown status values", () => {
    const bundlers = [{ key: "esbuild", label: "esbuild", distDir: "esbuild-dist" }];
    assert.throws(
      () =>
        renderComparisonTable(
          [{ id: "bad", title: "bad", statuses: { esbuild: "unknown" } }],
          bundlers,
        ),
      /Invalid status "unknown"/,
    );
    assert.throws(
      () => renderCaseTable({ esbuild: "unknown" }, bundlers),
      /Invalid status "unknown"/,
    );
  });
});

describe("spliceComparisonTable & spliceBetweenAnchors", () => {
  it("replaces content strictly between anchors while preserving surrounding bytes", () => {
    const doc = `# Title   \n${COMPARISON_START}\nold\n${COMPARISON_END}\nafter  \n`;
    const out = spliceComparisonTable(doc, "| Case |\n");
    assert.equal(
      out,
      `# Title   \n${COMPARISON_START}\n\n| Case |\n\n${COMPARISON_END}\nafter  \n`,
    );
  });

  it("preserves CRLF line endings when splicing into CRLF documents", () => {
    const doc = `before\r\n${COMPARISON_START}\r\nold\r\n${COMPARISON_END}\r\nafter\r\n`;
    const out = spliceComparisonTable(doc, "| a |\n| b |");
    assert.equal(
      out,
      `before\r\n${COMPARISON_START}\r\n\r\n| a |\r\n| b |\r\n\r\n${COMPARISON_END}\r\nafter\r\n`,
    );
  });

  it("throws on missing, reversed, or duplicate anchors", () => {
    assert.throws(
      () => spliceComparisonTable("no anchors here", "x"),
      /Missing comparison anchors/,
    );
    assert.throws(
      () =>
        spliceBetweenAnchors(
          `${COMPARISON_END}\n${COMPARISON_START}`,
          COMPARISON_START,
          COMPARISON_END,
          "x",
          "comparison",
        ),
      /Malformed comparison anchors/,
    );
    assert.throws(
      () =>
        spliceComparisonTable(
          `${COMPARISON_START}\n${COMPARISON_START}\n${COMPARISON_END}`,
          "x",
        ),
      /Duplicate comparison anchors/,
    );
  });
});

describe("parseReadmeStatuses", () => {
  it("parses all cases from README.md and matches case headings", () => {
    const readme = fs.readFileSync(README_PATH, "utf8");
    const rows = parseReadmeStatuses(readme);
    assert.equal(rows.length, CASES.length);

    const headings = new Set(
      readme
        .split(/\r?\n/)
        .filter((line) => line.startsWith("## "))
        .map((line) => line.slice(3).trim()),
    );

    for (const row of rows) {
      assert.ok(
        headings.has(row.title),
        `README.md is missing "## ${row.title}" heading for case "${row.id}"`,
      );
      for (const b of BUNDLERS) {
        assert.ok(
          row.statuses[b.key] === "success" || row.statuses[b.key] === "failed",
          `Unexpected status for ${row.id}/${b.key}: ${row.statuses[b.key]}`,
        );
      }
    }
  });

  it("rejects missing bundlers, duplicates, and invalid statuses", () => {
    const sampleCase = [{ id: "demo", title: "demo", markers: [] }];
    const sampleBundlers = [
      { key: "esbuild", label: "esbuild", distDir: "esbuild-dist" },
      { key: "webpack", label: "webpack", distDir: "webpack-dist" },
    ];

    const missingBundlerDoc = [
      "<!-- status:demo:start -->",
      "| Title | Status |",
      "| --- | --- |",
      "| esbuild | success |",
      "<!-- status:demo:end -->",
    ].join("\n");
    assert.throws(
      () =>
        parseReadmeStatuses(missingBundlerDoc, {
          cases: sampleCase,
          bundlers: sampleBundlers,
        }),
      /Missing bundler status\(es\) \[webpack\]/,
    );

    const invalidStatusDoc = [
      "<!-- status:demo:start -->",
      "| Title | Status |",
      "| --- | --- |",
      "| esbuild | maybe |",
      "| webpack | success |",
      "<!-- status:demo:end -->",
    ].join("\n");
    assert.throws(
      () =>
        parseReadmeStatuses(invalidStatusDoc, {
          cases: sampleCase,
          bundlers: sampleBundlers,
        }),
      /Invalid status "maybe"/,
    );

    const duplicateBundlerDoc = [
      "<!-- status:demo:start -->",
      "| Title | Status |",
      "| --- | --- |",
      "| esbuild | success |",
      "| esbuild | failed |",
      "| webpack | success |",
      "<!-- status:demo:end -->",
    ].join("\n");
    assert.throws(
      () =>
        parseReadmeStatuses(duplicateBundlerDoc, {
          cases: sampleCase,
          bundlers: sampleBundlers,
        }),
      /Duplicate bundler "esbuild"/,
    );
  });
});

describe("parseCliArgs", () => {
  it("accepts valid option combinations", () => {
    assert.deepEqual(parseCliArgs([]), {
      build: false,
      fromDist: false,
      fromReadme: false,
      check: false,
      stdout: false,
      help: false,
    });
    assert.deepEqual(parseCliArgs(["--from-readme", "--stdout"]), {
      build: false,
      fromDist: false,
      fromReadme: true,
      check: false,
      stdout: true,
      help: false,
    });
    assert.deepEqual(parseCliArgs(["--from-dist", "--check"]), {
      build: false,
      fromDist: true,
      fromReadme: false,
      check: true,
      stdout: false,
      help: false,
    });
    assert.deepEqual(parseCliArgs(["--build", "--check"]), {
      build: true,
      fromDist: false,
      fromReadme: false,
      check: true,
      stdout: false,
      help: false,
    });
  });

  it("rejects unknown or conflicting flags", () => {
    assert.throws(() => parseCliArgs(["--bogus"]), /Unknown option: --bogus/);
    assert.throws(
      () => parseCliArgs(["--build", "--from-readme"]),
      /cannot be used together/,
    );
    assert.throws(
      () => parseCliArgs(["--from-dist", "--from-readme"]),
      /cannot be used together/,
    );
    assert.throws(
      () => parseCliArgs(["--check", "--stdout"]),
      /cannot be used together/,
    );
  });
});

describe("evaluateAllCases", () => {
  it("throws a helpful error when no dist outputs exist at all", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tree-shake-empty-"));
    try {
      await assert.rejects(
        () =>
          evaluateAllCases({
            rootDir: tmpDir,
            cases: [{ id: "basic", title: "basic", markers: ["__MARKER__"] }],
            bundlers: [
              { key: "esbuild", label: "esbuild", distDir: "esbuild-dist" },
            ],
          }),
        /No bundler build outputs found/,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("evaluates present dist outputs and marks only missing bundlers failed", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tree-shake-eval-"));
    try {
      const esbuildDir = path.join(tmpDir, "packages", "basic", "esbuild-dist");
      const webpackDir = path.join(tmpDir, "packages", "basic", "webpack-dist");
      fs.mkdirSync(esbuildDir, { recursive: true });
      fs.mkdirSync(webpackDir, { recursive: true });
      // Marker kept in dead local var -> terser removes unused declaration -> success
      fs.writeFileSync(
        path.join(esbuildDir, "index.js"),
        'const dead = "__MARKER__"; console.log("ok");',
      );
      // Marker used -> kept after terser -> failed
      fs.writeFileSync(
        path.join(webpackDir, "main.js"),
        'console.log("__MARKER__");',
      );

      const rows = await evaluateAllCases({
        rootDir: tmpDir,
        cases: [{ id: "basic", title: "basic", markers: ["__MARKER__"] }],
        bundlers: [
          { key: "esbuild", label: "esbuild", distDir: "esbuild-dist" },
          { key: "webpack", label: "webpack", distDir: "webpack-dist" },
          { key: "parcel", label: "parcel", distDir: "parcel-dist" },
        ],
      });

      assert.deepEqual(rows, [
        {
          id: "basic",
          title: "basic",
          statuses: {
            esbuild: "success",
            webpack: "failed",
            parcel: "failed",
          },
        },
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("README scoping and cross-table consistency", () => {
  const sampleCases = [
    { id: "basic", title: "basic", markers: ["__SHAKE__basic__b__"] },
  ];
  const sampleBundlers = [
    { key: "esbuild", label: "esbuild", distDir: "esbuild-dist" },
    { key: "webpack", label: "webpack", distDir: "webpack-dist" },
  ];

  async function createFixtureReadme(tmpDir, { titleSuffix = "" } = {}) {
    const readmePath = path.join(tmpDir, "README.md");
    const base = [
      `# Result${titleSuffix}`,
      "",
      "## Comparison",
      "",
      COMPARISON_START,
      COMPARISON_END,
      "",
      "## basic",
      "",
      "<!-- status:basic:start -->",
      "<!-- status:basic:end -->",
      "",
    ].join("\n");
    const initial = await updateAllReadmeTables(
      base,
      [
        {
          id: "basic",
          title: "basic",
          statuses: { esbuild: "success", webpack: "success" },
        },
      ],
      { bundlers: sampleBundlers, filePath: readmePath },
    );
    fs.writeFileSync(readmePath, initial);
    return readmePath;
  }

  it("ignores formatting outside the comparison block and preserves surrounding bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tree-shake-scope-"));
    try {
      const readmePath = await createFixtureReadme(tmpDir, {
        titleSuffix: "   ",
      });
      const noop = () => {};

      // Trailing spaces on `# Result   ` must NOT fail --check or --from-readme --check.
      const check1 = await runComparisonCli(["--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(check1.exitCode, 0);

      const check2 = await runComparisonCli(["--from-readme", "--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(check2.exitCode, 0);

      // Flip a per-case status so the comparison table actually becomes stale.
      const before = fs.readFileSync(readmePath, "utf8");
      const stale = before.replace("| esbuild | success |", "| esbuild | failed  |");
      fs.writeFileSync(readmePath, stale);

      const checkStale = await runComparisonCli(["--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(checkStale.exitCode, 1);

      // Rewriting the comparison block must update the table AND keep `# Result   ` intact.
      const writeRes = await runComparisonCli([], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(writeRes.exitCode, 0);
      assert.equal(writeRes.updated, true);

      const after = fs.readFileSync(readmePath, "utf8");
      assert.ok(
        after.startsWith("# Result   \n"),
        "Surrounding trailing spaces outside the comparison block were modified",
      );
      assert.match(after, /\| \[basic\]\(#basic\)\s+\|\s+❌\s+\|\s+✅\s+\|/);

      const recheck = await runComparisonCli(["--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(recheck.exitCode, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("syncs both comparison and per-case tables when updating from dist outputs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tree-shake-sync-"));
    try {
      const readmePath = await createFixtureReadme(tmpDir, {
        titleSuffix: "  ",
      });
      for (const b of sampleBundlers) {
        const dir = path.join(tmpDir, "packages", "basic", b.distDir);
        fs.mkdirSync(dir, { recursive: true });
        // Keep the marker so both bundlers fail.
        fs.writeFileSync(
          path.join(dir, "index.js"),
          'console.log("__SHAKE__basic__b__");',
        );
      }

      const noop = () => {};

      // Dist check fails before syncing because README still reports success.
      const distCheckBefore = await runComparisonCli(["--from-dist", "--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(distCheckBefore.exitCode, 1);

      // Updating from dist must update BOTH the overview and the per-case table together.
      const syncRes = await runComparisonCli(["--from-dist"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(syncRes.exitCode, 0);
      assert.equal(syncRes.updated, true);

      const updated = fs.readFileSync(readmePath, "utf8");
      assert.ok(
        updated.startsWith("# Result  \n"),
        "Surrounding README prose was unexpectedly modified",
      );
      assert.match(updated, /\| \[basic\]\(#basic\)\s+\|\s+❌\s+\|\s+❌\s+\|/);
      const parsed = parseReadmeStatuses(updated, {
        cases: sampleCases,
        bundlers: sampleBundlers,
      });
      assert.deepEqual(parsed[0].statuses, {
        esbuild: "failed",
        webpack: "failed",
      });

      // Both README-derived check and dist-backed check now pass.
      const readmeCheck = await runComparisonCli(["--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(readmeCheck.exitCode, 0);

      const distCheckAfter = await runComparisonCli(["--from-dist", "--check"], {
        rootDir: tmpDir,
        readmePath,
        cases: sampleCases,
        bundlers: sampleBundlers,
        log: noop,
        error: noop,
      });
      assert.equal(distCheckAfter.exitCode, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("updateComparisonSection formats only the table block", async () => {
    const doc = `# Result   \n${COMPARISON_START}\nold\n${COMPARISON_END}\nfooter  \n`;
    const updated = await updateComparisonSection(
      doc,
      [
        {
          id: "basic",
          title: "basic",
          statuses: { esbuild: "success", webpack: "failed" },
        },
      ],
      { bundlers: sampleBundlers },
    );
    assert.ok(updated.startsWith("# Result   \n"));
    assert.ok(updated.endsWith("\nfooter  \n"));
  });
});

describe("CLI execution", () => {
  it("prints help with --help", () => {
    const out = execFileSync(process.execPath, [SCRIPT_PATH, "--help"], {
      encoding: "utf8",
    });
    assert.match(out, /Usage: node scripts\/generate-comparison-table\.mjs/);
  });

  it("prints the formatted comparison table with --stdout and --from-readme --stdout", () => {
    const outDefault = execFileSync(
      process.execPath,
      [SCRIPT_PATH, "--stdout"],
      { encoding: "utf8" },
    );
    const outExplicit = execFileSync(
      process.execPath,
      [SCRIPT_PATH, "--from-readme", "--stdout"],
      { encoding: "utf8" },
    );
    assert.equal(outDefault, outExplicit);
    assert.match(outDefault, /\| Case\s+\|/);
    assert.match(outDefault, /\[basic\]\(#basic\)/);
    assert.match(outDefault, /\| \*\*Total\*\*/);
  });

  it("verifies README.md is up to date with --check and --from-readme --check", () => {
    const out1 = execFileSync(process.execPath, [SCRIPT_PATH, "--check"], {
      encoding: "utf8",
    });
    assert.match(out1, /up to date/);

    const out2 = execFileSync(
      process.execPath,
      [SCRIPT_PATH, "--from-readme", "--check"],
      { encoding: "utf8" },
    );
    assert.match(out2, /up to date/);
  });

  it("exits non-zero on invalid flags", () => {
    assert.throws(
      () =>
        execFileSync(process.execPath, [SCRIPT_PATH, "--unknown"], {
          encoding: "utf8",
          stdio: "pipe",
        }),
      (err) => err.status === 1 && /Unknown option/.test(err.stderr),
    );
  });
});
