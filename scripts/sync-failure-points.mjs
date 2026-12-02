// Copies the Kinetic failure-point catalog into the portal (lib/failure-points/catalog.json).
//
//   node scripts/sync-failure-points.mjs <path to cats-infra/reference/failure-points.json>
//
// The catalog's single source is cats-infra (reference/failure-points.json, rendered to
// FAILURE-POINTS.md and read by the QA Console). Run this after it changes, then rebuild and deploy.
// Drops the fields that describe one PC (`repos`) and checks the shape the portal relies on.
import fs from "node:fs";
import path from "node:path";

const src = process.argv[2];
if (!src) {
  console.error("Usage: node scripts/sync-failure-points.mjs <cats-infra/reference/failure-points.json>");
  process.exit(2);
}
const c = JSON.parse(fs.readFileSync(src, "utf8").replace(/^﻿/, ""));
const problems = [];
const seen = new Set();
for (const e of c.entries ?? []) {
  if (!/^FP-(MS|DP|QC)-[A-Z]?\d+$/.test(e.id)) problems.push(`${e.id}: bad id`);
  if (seen.has(e.id)) problems.push(`${e.id}: duplicate`);
  seen.add(e.id);
  if (!c.severities?.[e.severity]) problems.push(`${e.id}: unknown severity ${e.severity}`);
  if (!c.categories?.[e.category]) problems.push(`${e.id}: unknown category ${e.category}`);
  for (const s of e.symptoms ?? []) {
    try { new RegExp(s, "i"); } catch (err) { problems.push(`${e.id}: bad symptom ${s}: ${err.message}`); }
  }
}
if (!c.entries?.length) problems.push("no entries");
if (problems.length) {
  console.error("Catalog not copied:\n  " + problems.join("\n  "));
  process.exit(1);
}
const out = {
  schema: c.schema,
  asOf: c.asOf,
  versions: c.versions,
  severities: c.severities,
  categories: c.categories,
  entries: c.entries,
  ruledOut: c.ruledOut ?? [],
};
const dest = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "lib", "failure-points", "catalog.json");
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 1) + "\n");
console.log(`Copied ${out.entries.length} failure points (as of ${out.asOf}) to ${dest}`);
