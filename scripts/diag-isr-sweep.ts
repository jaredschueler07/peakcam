// Offline sweep check: reads the hourly edge-log export described in
// docs/ops/isr-sweep.md and prints the hours that look like a crawler
// regenerating every resort page, each against the same UTC hour on ordinary
// days. Reads only the file you pass; no network, no database.
//
//   npx tsx scripts/diag-isr-sweep.ts hourly.json [--catalog 319] [--reads-per-render 1]
//
// --reads-per-render is 1 once the per-render resort lookup memo is deployed
// (it was ~2 before, when generateMetadata and the page each looked it up).
import { readFileSync } from "node:fs";
import { findSweeps, parseHourRows } from "../lib/isr-sweep";

function flag(args: string[], name: string, fallback: number): number {
  const i = args.indexOf(name);
  if (i === -1) return fallback;
  const value = Number(args[i + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} needs a positive number`);
  return value;
}

function main(): void {
  const args = process.argv.slice(2);
  const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!file) {
    console.error("usage: tsx scripts/diag-isr-sweep.ts hourly.json [--catalog 319] [--reads-per-render 1]");
    process.exit(2);
  }
  const rows = parseHourRows(JSON.parse(readFileSync(file, "utf8")));
  const findings = findSweeps(rows, {
    catalogSize: flag(args, "--catalog", 319),
    readsPerRender: flag(args, "--reads-per-render", 1),
  });
  console.log(`${rows.length} hours read, ${findings.length} sweep hour(s) found.`);
  for (const f of findings) {
    console.log(
      `${f.hour}Z  slug reads ${f.slugReads} (${f.distinctSlugs} slugs)  same-hour ordinary ${f.baselineSlugReads}  x${f.ratio}  ~${f.estRenders} page renders, ~${f.estExtraRenders} above normal`,
    );
  }
}

main();
