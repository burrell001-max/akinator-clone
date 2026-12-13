#!/usr/bin/env node
/* Negative test for the GoatCounter pageview guard in check-site.mjs.

     node tools/qa/check-pageview-negative.mjs

   The guard passes as long as every page carries the tag, so a guard that
   stopped firing looks exactly like a guard that works. This test copies the
   site to a throwaway folder in the OS temp directory and breaks the tag on
   four pages, each in one of the ways the guard exists to catch:

     faq.html      the tag is gone
     about.html    the tag counts on another account
     blog.html     the tag appears twice
     contact.html  the tag loads another loader

   The guard reports one fault per page, so all four faults sit in one copy and
   one run. The copy is checked as committed first (it must pass), then broken,
   and the run must name exactly those four pages and no others.

   The copy is a plain export. It carries no .git, and the child run gets CI
   taken out of its environment, because check-content.mjs needs commit history
   for the sitemap <lastmod> half and fails in CI when the history is missing.
   That half runs on the real checkout in the step above; here it would add an
   unrelated problem to every case.
*/

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ROOT } from "./lib.mjs";

const ENDPOINT = "https://mindgenie.goatcounter.com/count";
const LOADER = "//gc.zgo.at/count.js";
const BAD_ENDPOINT = "https://example.goatcounter.com/count";
const BAD_LOADER = "//example.com/count.js";
const TAG = /<script\b[^>]*data-goatcounter[^>]*>/i;

const problems = [];
const scratch = await mkdtemp(join(tmpdir(), "mg-pageview-guard-"));

/* The copy's own tools are run, so tools/qa/lib.mjs resolves ROOT to the copy
   and the repository is never read by the check under test. */
function runCheckSite() {
  const env = { ...process.env };
  delete env.CI;
  const result = spawnSync(process.execPath, [join(scratch, "tools", "qa", "check-site.mjs")], {
    cwd: scratch,
    env,
    encoding: "utf8",
    timeout: 300000
  });
  return {
    status: result.status,
    output: `${result.stdout || ""}${result.stderr || ""}`
  };
}

const failLines = (output) => output.split(/\r?\n/).filter((line) => line.startsWith("FAIL: "));

/* Each fault leaves the rest of the page alone, so the broken tag is the only
   problem on that page and the guard must name exactly it. */
const faults = [
  {
    page: "faq.html",
    label: "a page without the GoatCounter tag fails",
    apply: () => "",
    reason: "missing the GoatCounter tag: this page counts nothing"
  },
  {
    page: "about.html",
    label: "a tag that counts on another account fails",
    apply: (tag) => tag.replace(ENDPOINT, BAD_ENDPOINT),
    reason: `data-goatcounter is "${BAD_ENDPOINT}", expected "${ENDPOINT}"`
  },
  {
    page: "blog.html",
    label: "a tag that appears twice fails",
    apply: (tag) => `${tag}${tag}`,
    reason: "has 2 GoatCounter tags; one page sends one pageview"
  },
  {
    page: "contact.html",
    label: "a tag that loads another loader fails",
    apply: (tag) => tag.replace(LOADER, BAD_LOADER),
    reason: `the GoatCounter tag loads "${BAD_LOADER}", expected "${LOADER}"`
  }
];

try {
  /* A copy that escaped the temp folder could overwrite the checkout. */
  if (!scratch.startsWith(tmpdir())) {
    throw new Error(`refusing to copy the site into ${scratch}: not under ${tmpdir()}`);
  }

  await cp(ROOT, scratch, {
    recursive: true,
    filter: (source) => {
      const name = source.replace(/\\/g, "/").split("/").pop();
      return name !== ".git" && name !== "node_modules" && name !== ".shots";
    }
  });

  const clean = runCheckSite();
  const cleanLines = failLines(clean.output);
  if (clean.status !== 0 || cleanLines.length) {
    problems.push(
      `the copy passes as committed: check-site.mjs exited ${clean.status}${cleanLines.length ? `\n    ${cleanLines.join("\n    ")}` : " with no FAIL line"}`
    );
  } else {
    console.log("ok: the copy passes as committed");
  }

  const expected = [];
  for (const fault of faults) {
    const path = join(scratch, fault.page);
    const original = await readFile(path, "utf8");
    const tag = (original.match(TAG) || [])[0];
    if (!tag) {
      throw new Error(`${fault.page} carries no GoatCounter tag, so this test has no tag to break`);
    }
    const broken = fault.apply(tag);
    if (broken === tag) {
      throw new Error(`${fault.page} does not carry ${ENDPOINT} and ${LOADER}, so "${fault.label}" would change nothing`);
    }
    await writeFile(path, original.replace(tag, broken));
    expected.push(`FAIL: ${fault.page}: ${fault.reason}`);
  }

  const broken = runCheckSite();
  const lines = failLines(broken.output);
  const missing = expected.filter((line) => !lines.includes(line));
  const extra = lines.filter((line) => !expected.includes(line));

  if (broken.status !== 1) {
    problems.push(`the broken copy: check-site.mjs exited ${broken.status}, expected 1`);
  }
  if (missing.length) {
    problems.push(`the guard did not name these faults\n    ${missing.join("\n    ")}`);
  }
  if (extra.length) {
    problems.push(`the four broken tags are the only faults in the copy, but check-site.mjs also reported\n    ${extra.join("\n    ")}`);
  }
  if (broken.status === 1 && !missing.length && !extra.length) {
    for (const fault of faults) console.log(`ok: ${fault.label}`);
  }
} finally {
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}

for (const problem of problems) console.log(`FAIL: ${problem}`);
console.log(`\nproblems: ${problems.length}`);
process.exit(problems.length ? 1 : 0);
