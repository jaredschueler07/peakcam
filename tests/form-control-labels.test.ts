// Every form control needs an accessible name. A placeholder is not one (it
// disappears on input and screen readers do not treat it as a label), and a
// caption in a sibling <p> or <span> is not associated with the control. On
// 2026-12-09 five controls had no name: the compare picker, the rider-report
// notes field, the homepage search and two on /alerts/manage. The two chip
// groups of the rider reports also showed their caption and their selection
// by colour alone.
//
// The source scan fails when a native control is added without a name; the
// render tests pin the two rider-report components.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConditionVoter } from "../components/resort/ConditionVoter";
import { UserConditionsForm } from "../components/resort/UserConditionsForm";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/** The source with comments blanked out, same length, so offsets still match. */
function withoutComments(source: string): string {
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^\s*\/\/.*$/gm, blank);
}

/** The opening tag that starts at `start`, read to its own `>`: a `>` inside an attribute expression or a string does not end it. */
function openingTag(source: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

export interface UnnamedControl {
  line: number;
  tag: string;
}

/**
 * Native <input>, <textarea> and <select> tags with no accessible name. A
 * control is named by aria-label or aria-labelledby, by a <label> that wraps
 * it, or by a <label htmlFor> in the same file that carries its id.
 */
export function unnamedControls(source: string): UnnamedControl[] {
  const code = withoutComments(source);
  const found: UnnamedControl[] = [];
  for (const match of code.matchAll(/<(input|textarea|select)\b/g)) {
    const start = match.index;
    const tag = openingTag(code, start);
    if (/\btype=["']hidden["']/.test(tag)) continue;
    if (/\baria-label(ledby)?=/.test(tag)) continue;
    const before = code.slice(0, start);
    const wrapped = (before.match(/<label\b/g) ?? []).length > (before.match(/<\/label>/g) ?? []).length;
    if (wrapped) continue;
    const id = tag.match(/\bid=("[^"]*"|\{[^}]*\})/);
    if (id && code.includes(`htmlFor=${id[1]}`)) continue;
    found.push({ line: before.split("\n").length, tag: tag.replace(/\s+/g, " ") });
  }
  return found;
}

test("unnamedControls tells a named control from a placeholder-only one", () => {
  assert.equal(unnamedControls(`<input type="text" placeholder="Add a resort…" />`).length, 1);
  assert.equal(unnamedControls(`<p>Notes</p><textarea rows={2} />`).length, 1);
  assert.equal(unnamedControls(`<span>Alert at</span><select value={n} onChange={(e) => set(e.target.value)}>`).length, 1);
  assert.equal(unnamedControls(`<input aria-label="Search resorts" onChange={(e) => go(e.target.value > "")} />`).length, 0);
  assert.equal(unnamedControls(`<select aria-labelledby={captionId}>`).length, 0);
  assert.equal(unnamedControls(`<label>Email <input type="email" /></label>`).length, 0);
  assert.equal(unnamedControls(`<label htmlFor={notesId}>Notes</label><textarea id={notesId} />`).length, 0);
  assert.equal(unnamedControls(`<label htmlFor="email">Email</label><input id="email" />`).length, 0);
  // An id that no label points at names nothing, and neither does a closed label beside the control.
  assert.equal(unnamedControls(`<label htmlFor="email">Email</label><input id="phone" />`).length, 1);
  assert.equal(unnamedControls(`<label>Email</label><input type="email" />`).length, 1);
  assert.equal(unnamedControls(`<input type="hidden" name="token" />`).length, 0);
  assert.equal(unnamedControls(`{/* <input placeholder="old" /> */}`).length, 0);
});

/** The unnamed controls of one file, one "file:line tag" line each. */
function offenders(file: string, source = readFileSync(file, "utf8")): string[] {
  return unnamedControls(source).map((control) => `${file}:${control.line} ${control.tag.slice(0, 120)}`);
}

test("no native form control is rendered without an accessible name", () => {
  assert.deepEqual([...tsxFiles("components"), ...tsxFiles("app")].flatMap((file) => offenders(file)), []);
});

// The homepage search was let through by an allowlist entry while its own
// change was in flight, and the entry outlived it: with the name taken off
// again, the scan above still passed.
test("the scan covers the homepage search: no file and no tag is exempt", () => {
  const file = join("components", "browse", "BrowsePage.tsx");
  const source = readFileSync(file, "utf8");
  const unnamed = source.replace(/\s+aria-label="Search resorts"/, "");
  assert.notEqual(unnamed, source, "the search input carries aria-label");
  const found = offenders(file, unnamed);
  assert.equal(found.length, 1, "the input with its name removed is reported");
  assert.ok(found[0].includes('<input ref={searchInputRef} id="resort-search"'), found[0]);
});

// ── The rider-report chip groups ───────────────────────────────────────────

// UserConditionsForm builds a Supabase browser client in an effect only; the
// values are here for the import, nothing is fetched in a static render.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

/** Every role="group" in the markup with the text of the element its aria-labelledby points at and its buttons. */
function chipGroups(html: string): { name: string | null; buttons: string[] }[] {
  return [...html.matchAll(/<div role="group" aria-labelledby="([^"]+)"[^>]*>([\s\S]*?)<\/div>/g)].map((group) => {
    const caption = html.match(new RegExp(`<p id="${group[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>([^<]*)</p>`));
    return { name: caption ? caption[1] : null, buttons: [...group[2].matchAll(/<button\b[^>]*>/g)].map((b) => b[0]) };
  });
}

test("the quick vote names its two chip groups and exposes the selection", () => {
  const html = renderToStaticMarkup(createElement(ConditionVoter, { resortId: "r", resortSlug: "alta", liveConditions: null }));
  const groups = chipGroups(html);
  assert.deepEqual(groups.map((g) => g.name), ["Snow Quality", "Comfort"]);
  assert.deepEqual(groups.map((g) => g.buttons.length), [5, 4]);
  for (const button of groups.flatMap((g) => g.buttons)) {
    assert.match(button, /type="button"/);
    assert.match(button, /aria-pressed="false"/, "nothing is selected on first render");
  }
});

test("the detailed report names its four chip groups and labels the notes field", () => {
  const html = renderToStaticMarkup(createElement(UserConditionsForm, { resortId: "r", resortSlug: "alta" }));
  const groups = chipGroups(html);
  assert.deepEqual(groups.map((g) => g.name), ["Snow Quality", "Visibility", "Wind", "Trail Conditions"]);
  assert.deepEqual(groups.map((g) => g.buttons.length), [5, 3, 4, 4]);
  for (const button of groups.flatMap((g) => g.buttons)) assert.match(button, /aria-pressed="false"/);
  assert.equal(new Set(html.match(/aria-labelledby="[^"]+"/g)).size, 4, "each group points at its own caption");

  const label = html.match(/<label for="([^"]+)"[^>]*>([^<]*)<\/label>/);
  assert.ok(label, "the notes field has a <label>");
  assert.equal(label[2], "Notes (optional)");
  assert.ok(html.includes(`<textarea id="${label[1]}"`), "the label points at the textarea");
  assert.doesNotMatch(html, /text-bark\/75/, "the hint is not dimmed below 4.5:1");
});

test("the two rider-report cards share a page without sharing an id", () => {
  const html = renderToStaticMarkup(createElement(ConditionVoter, { resortId: "r", resortSlug: "alta", liveConditions: null }))
    + renderToStaticMarkup(createElement(UserConditionsForm, { resortId: "r", resortSlug: "alta" }));
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, 7, "two vote captions, four report captions and the notes field");
  assert.equal(new Set(ids).size, ids.length, ids.join(", "));
});

// ── Ids in server-rendered next/dynamic components ─────────────────────────

/** The module files a source loads with `next/dynamic` and still renders on the server. */
function serverRenderedDynamicImports(file: string): string[] {
  const source = withoutComments(readFileSync(file, "utf8"));
  return [...source.matchAll(/\bdynamic\(\s*\(\)\s*=>\s*import\("([^"]+)"\)/g)].flatMap((call) => {
    // To the end of this call: the options object, when there is one, closes it.
    const rest = source.slice(call.index, source.indexOf(");\n", call.index));
    if (/ssr:\s*false/.test(rest)) return [];
    const path = call[1].startsWith("@/") ? call[1].slice(2) : join(file, "..", call[1]);
    return [`${path}.tsx`];
  });
}

test("a component next/dynamic renders on the server takes no id from useId()", () => {
  // next/dynamic puts a preload node beside the component on the server only, so useId() counts
  // differently there and the browser reports a hydration mismatch on every id it made.
  const loaded = [...tsxFiles("app"), ...tsxFiles("components")].flatMap(serverRenderedDynamicImports);
  for (const expected of ["components/resort/ConditionVoter.tsx", "components/resort/UserConditionsForm.tsx"]) assert.ok(loaded.includes(expected), `the scan no longer sees ${expected}`);
  assert.deepEqual(loaded.filter((path) => /\buseId\(/.test(withoutComments(readFileSync(path, "utf8")))), []);
});
