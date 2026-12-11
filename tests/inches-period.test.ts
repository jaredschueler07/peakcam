// inches() in lib/quotable.ts returns the abbreviation with its period
// ("37 in."), so a template that puts another period after it prints
// "37 in..". On 2026-12-09 that was on every card of /passes and in the meta
// description of every pass page and snow-report hub. lib/quotable.ts guards
// its own sentences (endSentence); this scan covers every other caller.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The index just past the `}` that closes the `${` interpolation whose body starts at `from`. */
function endOfInterpolation(source: string, from: number): number {
  let depth = 1;
  let i = from;
  while (depth > 0 && i < source.length) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") depth--;
    i++;
  }
  return i;
}

/**
 * Every `${inches(…)}` in a template literal that a period follows, either
 * directly or after further interpolations (`${inches(x)}${note}.`): those can
 * be empty, and then the period lands on "in." just the same.
 */
export function doubledPeriods(source: string): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  for (const match of source.matchAll(/\$\{inches\(/g)) {
    let end = endOfInterpolation(source, match.index + 2);
    while (source.startsWith("${", end)) end = endOfInterpolation(source, end + 2);
    if (source[end] === ".") found.push({ line: source.slice(0, match.index).split("\n").length, text: source.slice(match.index, end + 1) });
  }
  return found;
}

test("doubledPeriods finds a period after inches(), directly or behind an interpolation that may be empty", () => {
  assert.equal(doubledPeriods("`Deepest base: ${lead.name}, ${inches(lead.baseIn!)}.`").length, 1);
  assert.equal(doubledPeriods('`${inches(lead.baseIn!)}${isModelEstimate(lead.source) ? " (model estimate)" : ""}.`').length, 1);
  assert.equal(doubledPeriods("`Deepest base: ${lead.name}, ${inches(lead.baseIn!)}`").length, 0);
  assert.equal(doubledPeriods('`${inches(lead.baseIn!)}${isModelEstimate(lead.source) ? " (model estimate)." : ""}`').length, 0);
  assert.equal(doubledPeriods("`${inches(row.new24In)} of new snow in 24 h.`").length, 0);
  assert.equal(doubledPeriods("`base ${inches(Number(s.depth ?? 0))}, then more.`").length, 0);
});

test("no sentence puts a second period after inches()", () => {
  // Only files that import the quotable inches(): lib/hub-copy.ts and
  // lib/resort-copy.ts have a local one that returns "N inches".
  const importsInches = /import\s*\{[^}]*\binches\b[^}]*\}\s*from\s*"[^"]*quotable"/;
  const offenders: string[] = [];
  let scanned = 0;
  for (const file of ["app", "components", "lib"].flatMap(sourceFiles)) {
    const source = readFileSync(file, "utf8");
    if (!importsInches.test(source)) continue;
    scanned++;
    for (const hit of doubledPeriods(source)) offenders.push(`${file}:${hit.line} ${hit.text}`);
  }
  assert.ok(scanned >= 5, `expected to scan the callers of inches(), scanned ${scanned}`);
  assert.deepEqual(offenders, []);
});
