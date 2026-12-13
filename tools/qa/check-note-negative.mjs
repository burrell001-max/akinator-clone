#!/usr/bin/env node
/* Negative test for the English-only note guard in check-site.mjs.

     node tools/qa/check-note-negative.mjs

   A guard that never fires is indistinguishable from a guard that works, and
   the note check has no failing page in the repository to prove otherwise. So
   this test copies the site to a throwaway folder in the OS temp directory,
   breaks the note tag on one page and runs the real check-site.mjs against the
   copy. The copy passes as committed, then fails twice: once with the whole
   tag removed and once with only data-en-note removed.

   The copy carries .git as well. check-content.mjs derives each sitemap
   <lastmod> from the commit that last touched the page and fails when it has
   no history to read, so a copy without .git would report a second, unrelated
   problem on every case.

   Nothing is written inside the repository, and the temp folder is deleted on
   the way out, including when a case fails. The pass/fail line printed here is
   the console output of check-site.mjs, so the test also proves the message a
   developer will read is the one that names the page and the tag.
*/

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ROOT } from "./lib.mjs";

const PAGE = "faq.html";
const TAG = '<script src="/en-note.js?v=2" data-en-note></script>';

const problems = [];
const scratch = await mkdtemp(join(tmpdir(), "mg-note-guard-"));

/* The copy's own tools are run, so tools/qa/lib.mjs resolves ROOT to the copy
   and the repository is never read by the check under test. */
function runCheckSite() {
  const result = spawnSync(process.execPath, [join(scratch, "tools", "qa", "check-site.mjs")], {
    cwd: scratch,
    encoding: "utf8",
    timeout: 300000
  });
  return {
    status: result.status,
    output: `${result.stdout || ""}${result.stderr || ""}`
  };
}

const failLines = (output) => output.split(/\r?\n/).filter((line) => line.startsWith("FAIL: "));

try {
  /* A copy that escaped the temp folder could overwrite the checkout. */
  if (!scratch.startsWith(tmpdir())) {
    throw new Error(`refusing to copy the site into ${scratch}: not under ${tmpdir()}`);
  }

  if (!existsSync(join(ROOT, ".git"))) {
    throw new Error(`no .git in ${ROOT}; run this test from a git clone, because check-content.mjs compares the sitemap dates with the commit history`);
  }

  await cp(ROOT, scratch, {
    recursive: true,
    filter: (source) => {
      const name = source.replace(/\\/g, "/").split("/").pop();
      return name !== "node_modules" && name !== ".shots";
    }
  });

  const pagePath = join(scratch, PAGE);
  const original = await readFile(pagePath, "utf8");
  if (!original.includes(TAG)) {
    throw new Error(`${PAGE} no longer carries ${TAG}, so this test has no tag to break`);
  }

  const cases = [
    {
      label: "the copy passes as committed",
      html: original,
      status: 0,
      reason: null
    },
    {
      label: "a page without the en-note.js tag fails",
      html: original.replace(TAG, ""),
      status: 1,
      reason: `${PAGE}: no en-note.js tag, so a visitor in another language is not told the page is in English`
    },
    {
      label: "a tag without data-en-note fails",
      html: original.replace(" data-en-note", ""),
      status: 1,
      reason: `${PAGE}: loads en-note.js without data-en-note, so it writes no note`
    }
  ];

  for (const testCase of cases) {
    await writeFile(pagePath, testCase.html);
    const { status, output } = runCheckSite();
    const lines = failLines(output);

    if (status !== testCase.status) {
      problems.push(`${testCase.label}: check-site.mjs exited ${status}, expected ${testCase.status}${lines.length ? `\n    ${lines.join("\n    ")}` : ""}`);
      continue;
    }
    if (testCase.reason) {
      if (!lines.includes(`FAIL: ${testCase.reason}`)) {
        problems.push(`${testCase.label}: expected "FAIL: ${testCase.reason}", got ${lines.length ? `\n    ${lines.join("\n    ")}` : "no FAIL line at all"}`);
        continue;
      }
      if (lines.length !== 1) {
        problems.push(`${testCase.label}: the removed tag is the only fault in the copy, but check-site.mjs reported ${lines.length} problems\n    ${lines.join("\n    ")}`);
        continue;
      }
    } else if (lines.length) {
      problems.push(`${testCase.label}: the untouched copy should be clean, but it failed with\n    ${lines.join("\n    ")}`);
      continue;
    }
    console.log(`ok: ${testCase.label}`);
  }
} finally {
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}

for (const problem of problems) console.log(`FAIL: ${problem}`);
console.log(`\nproblems: ${problems.length}`);
process.exit(problems.length ? 1 : 0);
