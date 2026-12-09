// The inch mark in UI is the double prime ″ (U+2033), never a straight quote:
// `36"` reads as a stray quotation mark, and screen readers say "quote".
// Audit #20 found the straight quote on the homepage strip (`Base"`, `24h"`),
// the map popup and bottom sheet, the compare table, the forecast table and
// the hub storm banner while 72 other places on the same page used ″.
//
// This scan fails when a component prints a number followed by a straight
// quote, in any of the ways the codebase wrote it:
//   JSX text        {snow.base_depth}&quot;   or   0&quot;
//   template string `${snow.base_depth}"`   or   `${n}"+`
//   quoted string   '100"+'
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import ts from "typescript";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/**
 * Files that keep the straight quote for a stated reason. A file listed here
 * is not required to still contain one.
 */
const ALLOWED: Record<string, string> = {
  // Rendered by next/og with a bundled font that may lack U+2033: check the glyph before changing it.
  "app/resorts/[slug]/opengraph-image.tsx": "OG image font",
  // The alerts pages are being edited on another branch of the same audit; one <option> label is left.
  "components/alerts/AlertManagePage.tsx": "owned by the alerts change",
};
// Not listed, because no pattern below can see it: components/map/MapView.tsx
// appends a lone '"' to the number in the marker's MapLibre text expression.
// The canvas draws it from the map style's glyph set, which may lack U+2033.

/**
 * Whether `text` holds a straight quote that follows `before` (a digit, a `}`)
 * and does not close a quotation opened earlier in `text`: true for `100"+`
 * and `6" to 12"`, false for `width="14"` and `"${needle}"`.
 */
function unpairedQuoteAfter(text: string, before: RegExp): boolean {
  let open = false;
  for (let at = 0; at < text.length; at++) {
    if (text[at] !== '"') continue;
    if (!open && at > 0 && before.test(text[at - 1])) return true;
    open = !open;
  }
  return false;
}

/**
 * Every single-quoted string literal in `source`, as written. Read from the
 * parsed file, not with a regex over the text: an apostrophe in a comment, in
 * JSX prose ("It's open") or inside a double-quoted string ("Season's top 25")
 * delimits nothing, and a regex that starts at one runs on to the next `'` on
 * the line and reports whatever straight quote lies between.
 */
function singleQuotedLiterals(source: string): string[] {
  const file = ts.createSourceFile("scan.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node)) {
      const written = node.getText(file);
      if (written.startsWith("'")) found.push(written);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The straight-quote inch marks in a source file, as short excerpts. */
export function straightQuoteInchMarks(source: string): string[] {
  const hits: string[] = [];
  // {expr}&quot;, 12&quot; and the strip labels Base&quot; / 24h&quot; / 48h&quot;.
  for (const match of source.matchAll(/(?:\}|\d|\b(?:Base|24h|48h|72h|7d))&quot;/g)) {
    hits.push(source.slice(Math.max(0, match.index - 30), match.index + match[0].length).trim());
  }
  // `${expr}"` closing a template string.
  for (const match of source.matchAll(/\$\{[^}`]*\}"`/g)) hits.push(match[0]);
  // `${expr}"+`: the quote is followed by more of the template string. Read
  // from the backtick before it, so `[data-mode="${mode}"]` is left alone.
  for (const match of source.matchAll(/\$\{[^}`]*\}"(?!`)/g)) {
    const from = source.lastIndexOf("`", match.index);
    if (from >= 0 && unpairedQuoteAfter(source.slice(from + 1, match.index + match[0].length), /\}/)) hits.push(match[0]);
  }
  // '100"+': a single-quoted string, where the straight quote needs no escape.
  for (const literal of singleQuotedLiterals(source)) {
    if (unpairedQuoteAfter(literal, /\d/)) hits.push(literal);
  }
  return hits;
}

test("straightQuoteInchMarks finds every spelling and leaves real quotations alone", () => {
  assert.equal(straightQuoteInchMarks("<span>{p.snowInches}&quot;</span>").length, 1);
  assert.equal(straightQuoteInchMarks("<span>0&quot;</span>").length, 1);
  assert.equal(straightQuoteInchMarks('<div className="pc-eyebrow">Base&quot;</div>').length, 1);
  assert.equal(straightQuoteInchMarks('value: snow ? `${snow.base_depth}"` : "—"').length, 1);
  assert.deepEqual(straightQuoteInchMarks("<span>{p.snowInches}″</span>"), []);
  assert.deepEqual(straightQuoteInchMarks('value: snow ? `${snow.base_depth}″` : "—"'), []);
  // A quoted word is not an inch mark.
  assert.deepEqual(straightQuoteInchMarks("<code>scoredBy: &quot;algorithmic&quot;</code>"), []);
  assert.deepEqual(straightQuoteInchMarks('const label = `tag "${needle}" matched`;'), []);

  // The map legend's scale ends were single-quoted, which neither pattern above saw.
  assert.deepEqual(straightQuoteInchMarks(`baseDepth: { title: "Base depth", max: '100"+' },`), [`'100"+'`]);
  assert.deepEqual(straightQuoteInchMarks(`const range = '6" to 12"';`), [`'6" to 12"'`]);
  assert.deepEqual(straightQuoteInchMarks('const max = `${n}"+`;'), ['${n}"']);
  assert.deepEqual(straightQuoteInchMarks('const line = `${base}" base, ${fresh}" new`;'), ['${base}"', '${fresh}"']);
  assert.deepEqual(straightQuoteInchMarks("baseDepth: { title: \"Base depth\", max: '100″+' },"), []);
  assert.deepEqual(straightQuoteInchMarks("const max = `${n}″+`;"), []);
  // A quote that closes an attribute or a quotation is not an inch mark.
  assert.deepEqual(straightQuoteInchMarks('root.querySelector(`[data-mode="${next.mode}"]`)?.focus();'), []);
  assert.deepEqual(straightQuoteInchMarks(`const icon = '<svg width="14" height="14">';`), []);
  assert.deepEqual(straightQuoteInchMarks(`pick('a') + "12" + pick('b')`), []);
  assert.deepEqual(straightQuoteInchMarks(`["concat", ["to-string", ["get", "baseDepth"]], '"']`), [], "MapView's marker expression: see ALLOWED");
});

test("an apostrophe that delimits nothing does not start a single-quoted string", () => {
  // JSX prose and a double-quoted attribute that ends in a digit.
  assert.deepEqual(straightQuoteInchMarks(`const a = <span aria-label="Resort's top 10">It's open</span>;`), []);
  // Two statements on one line: the apostrophe sits inside a double-quoted string.
  assert.deepEqual(straightQuoteInchMarks(`const label = "Season's top 25"; const fallback = 'none';`), []);
  // A comment that quotes the old spelling.
  assert.deepEqual(straightQuoteInchMarks(`// Use the double prime, not '100"+'\nconst max = "100″+";`), []);
  // The real thing is still found beside them, in a statement and in a JSX attribute.
  assert.deepEqual(
    straightQuoteInchMarks(`const label = "Season's top 25"; const max = '25"+';`),
    [`'25"+'`],
  );
  assert.deepEqual(straightQuoteInchMarks(`const a = <span title='6" deep'>It's open</span>;`), [`'6" deep'`]);
});

test("no component prints inches with a straight quote", () => {
  const offenders: string[] = [];
  for (const file of [...tsxFiles("components"), ...tsxFiles("app")]) {
    if (file.split(sep).join("/") in ALLOWED) continue;
    for (const hit of straightQuoteInchMarks(readFileSync(file, "utf8"))) offenders.push(`${file}: ${hit}`);
  }
  assert.deepEqual(offenders, []);
});
