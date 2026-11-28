#!/usr/bin/env node
/* Stamps every <lastmod> in sitemap.xml from the page itself and from git.

     node tools/build/sync-dates.mjs            # rewrite sitemap.xml
     node tools/build/sync-dates.mjs --check    # report drift, write nothing

   The convention, which tools/qa/check-content.mjs enforces:

     1. A page that prints its own date ("Published ...", "Last updated ...")
        carries that date. It is the site's public claim about the content, and
        a house-style change (a new footer link, an ad tag) must not overrule it.
     2. A page with no printed date carries the UTC date of the last commit that
        touched the file, so the value is derived rather than stamped.

   UTC, not the committer's local time, is used throughout: git records the
   committer's offset, and an earlier batch of dates used local days while a
   later one used UTC, which left one field with two conventions. One clock
   keeps the sitemap identical on every machine.

   Full history is required: a shallow clone has one commit, so per-file dates
   would be wrong, and a wrong date is worse than a refusal. The CI workflow
   checks out with fetch-depth: 0 for exactly this reason.
*/

import { readFile, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ROOT } from "../qa/lib.mjs";

const SITEMAP = join(ROOT, "sitemap.xml");
const SITE = "https://mindgenieai.xyz/";
const checkOnly = process.argv.includes("--check");

const git = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

try {
  git(["rev-parse", "--is-inside-work-tree"]);
} catch {
  console.error("sync-dates: not a git checkout, so per-file dates cannot be derived.");
  process.exit(1);
}
if (git(["rev-parse", "--is-shallow-repository"]) === "true") {
  console.error("sync-dates: shallow clone. Run `git fetch --unshallow` first; dates would otherwise be wrong.");
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
const utcDate = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");

/* The newest date a page prints, in the same shape check-content.mjs reads. */
function printedDate(html) {
  const dates = [...html.matchAll(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/g)].map((match) => match[1]).sort();
  return dates.length ? dates.at(-1) : "";
}

const sitemap = await readFile(SITEMAP, "utf8");
const changes = [];
const problems = [];
const rewrites = [];

for (const match of sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
  const block = match[0];
  const loc = (block.match(/<loc>([^<]+)<\/loc>/) || [])[1] || "";
  const lastmod = (block.match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || "";
  if (!loc.startsWith(SITE)) continue;

  const path = loc.slice(SITE.length);
  const file = path === "" || path.endsWith("/") ? join(path, "index.html") : path;
  const rel = file.split("\\").join("/");
  try {
    statSync(join(ROOT, rel));
  } catch {
    problems.push(`${loc} points at a missing file ${rel}`);
    continue;
  }

  const html = await readFile(join(ROOT, rel), "utf8");
  const printed = printedDate(html);
  const committed = utcDate(git(["log", "-1", "--format=%cI", "--", rel]));
  const wanted = printed || committed;

  if (!wanted) {
    problems.push(`${loc}: no printed date and no commit history for ${rel}`);
    continue;
  }
  if (wanted > today) problems.push(`${loc}: derived date ${wanted} is in the future`);
  if (printed && committed && printed > committed) {
    problems.push(`${loc}: prints ${printed}, later than the last commit that touched it (${committed})`);
  }
  if (wanted === lastmod) continue;
  changes.push(`${lastmod || "(none)"} -> ${wanted}  ${printed ? "printed" : "commit "}  ${loc}`);
  rewrites.push([block, block.replace(/<lastmod>[^<]*<\/lastmod>/, `<lastmod>${wanted}</lastmod>`)]);
}

for (const problem of problems) console.log(`problem: ${problem}`);
for (const change of changes) console.log(change);

if (problems.length) {
  console.log(`\n${problems.length} problem(s); sitemap.xml was not written.`);
  process.exit(1);
}

const total = (sitemap.match(/<url>/g) || []).length;
if (checkOnly) {
  console.log(`\n${changes.length} of ${total} <lastmod> values disagree with the page and its history.`);
  process.exit(changes.length ? 1 : 0);
}

let next = sitemap;
for (const [before, after] of rewrites) next = next.replace(before, after);
if (next !== sitemap) await writeFile(SITEMAP, next, "utf8");
console.log(`\n${changes.length} of ${total} <lastmod> values updated.`);
