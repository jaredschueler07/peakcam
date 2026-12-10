// Colour contrast of the design tokens (audit #17).
//
// WCAG 2.x AA asks 4.5:1 for text under 24px (18.66px when bold) and 3:1 for
// larger text and for graphics. On 2026-12-09:
//   17a  the cream-50 label of every GOOD chip, and the cream numerals on the
//        GOOD map markers, sat on the moss #6d8a4a at 3.56:1;
//   17b  sixteen buttons, badges and pills (and two icon circles beside them)
//        set cream-50 on bright alpen #d9552f at 3.62:1. No text colour in the
//        palette passes on that fill, so text goes on alpen-dk and bright alpen
//        keeps the large numerals, dots, bars and the logo;
//   17c  alpen text on the ink bar (the powder ticker, the active nav link)
//        was 4.06:1. alpen-50 is the on-ink tint for it, 4.70:1.
// The review of those changes added the last section: two pieces of small
// bright-alpen text on paper (3.23:1 on cream) that are now alpen-dk.
//
// The ratios here are computed from tailwind.config.ts, so a token edit that
// takes a pair under AA fails. The scans keep the hand-kept copies of a hex
// (the --pc-* variables, the MapLibre paint literals, the legend) on the token
// and read the fill / text pairs out of the class strings the components use.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderWithRouter } from "./helpers/render-with-router";
import ts from "typescript";
import config from "../tailwind.config";
import { PowderTicker } from "../components/home/PowderTicker";
import { conditionColor } from "../lib/map-utils";
import type { ConditionRating } from "../lib/types";

const AA_TEXT = 4.5;
const RATINGS: ConditionRating[] = ["great", "good", "fair", "poor"];

// ── WCAG arithmetic ──────────────────────────────────────────────────────────

/** WCAG 2.x relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio of two `#rrggbb` colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

/** `fg` at `alpha` painted over `bg`: what a `text-ink/80` class resolves to on a solid fill. */
export function blend(fg: string, alpha: number, bg: string): string {
  const mix = (at: number) =>
    Math.round(parseInt(fg.slice(at, at + 2), 16) * alpha + parseInt(bg.slice(at, at + 2), 16) * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}

test("contrast() reproduces the WCAG reference ratios", () => {
  assert.equal(contrast("#ffffff", "#000000"), 21);
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#3c5a3a", "#3c5a3a"), 1);
  // #767676 is the lightest grey that passes AA on white; one step lighter fails.
  assert.equal(contrast("#767676", "#ffffff").toFixed(2), "4.54");
  assert.equal(contrast("#777777", "#ffffff").toFixed(2), "4.48");
  assert.equal(blend("#ffffff", 0.5, "#000000"), "#808080");
  assert.equal(blend("#faf4e6", 1, "#2a1f14"), "#faf4e6");
});

// ── Tokens ───────────────────────────────────────────────────────────────────

const palette = config.theme?.extend?.colors as Record<string, string | Record<string, string>>;

/** The hex behind a Tailwind colour name ("ink", "cream", "cream-50", "alpen-dk"), or null. */
export function findToken(name: string): string | null {
  if (name === "white") return "#ffffff";
  if (name === "black") return "#000000";
  const whole = palette[name];
  if (typeof whole === "string") return whole;
  if (whole) return whole.DEFAULT ?? null;
  const cut = name.lastIndexOf("-");
  const family = cut > 0 ? palette[name.slice(0, cut)] : undefined;
  return (typeof family === "object" && family[name.slice(cut + 1)]) || null;
}

/** The hex behind a Tailwind colour name; fails when the config has no such colour. */
export function token(name: string): string {
  const hex = findToken(name);
  assert.ok(hex, `tailwind.config.ts has no colour "${name}"`);
  return hex;
}

test("token() reads the palette the way a class name does", () => {
  assert.equal(token("ink"), "#2a1f14");
  assert.equal(token("cream"), "#f1e7cf");
  assert.equal(token("cream-50"), "#faf4e6");
  assert.equal(token("forest-dk"), "#1f3322");
  assert.equal(token("white"), "#ffffff");
  assert.equal(findToken("sm"), null);
  assert.equal(findToken("cream-900"), null);
});

// ── Class strings ────────────────────────────────────────────────────────────

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path.split(sep).join("/")] : [];
  });
}

const SOURCES = ["app", "components", "lib"].flatMap(sourceFiles);

/** A string from a source file, with the strings that can land on the same element. */
export interface ClassString {
  where: string;
  text: string;
  /** Each entry joins `text` in at least one case: a branch inside a template, the `text` beside a `bg`. */
  companions: string[];
}

/**
 * Every string a file could hand to `className`, read from the syntax tree so
 * comments and JSX text never count and a string may span lines:
 *  - each string literal and plain template on its own;
 *  - a template with `${}`: its fixed text, with every string inside its
 *    expressions as a companion;
 *  - a `+` chain: its strings joined, since all of them apply at once;
 *  - an object that splits one element into `bg` and `text` properties.
 */
export function classStrings(source: string, file = "inline.tsx"): ClassString[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: ClassString[] = [];
  const isPlain = (node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const fixedText = (node: ts.TemplateExpression) =>
    [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
  const isPlus = (node: ts.Node): node is ts.BinaryExpression =>
    ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  const stringsIn = (node: ts.Node): string[] => {
    if (isPlain(node)) return [node.text];
    const found: string[] = ts.isTemplateExpression(node) ? [fixedText(node)] : [];
    ts.forEachChild(node, (child) => void found.push(...stringsIn(child)));
    return found;
  };
  const add = (node: ts.Node, text: string, companions: string[] = []) =>
    out.push({ where: `${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`, text, companions });
  const visit = (node: ts.Node): void => {
    if (isPlain(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      add(node, fixedText(node), node.templateSpans.flatMap((span) => stringsIn(span.expression)));
    } else if (isPlus(node) && !isPlus(node.parent)) {
      const operands = (side: ts.Expression): ts.Expression[] => (isPlus(side) ? [...operands(side.left), ...operands(side.right)] : [side]);
      const parts = operands(node).flatMap((operand) => (isPlain(operand) ? [operand.text] : ts.isTemplateExpression(operand) ? [fixedText(operand)] : []));
      if (parts.length > 1) add(node, parts.join(" "));
    } else if (ts.isObjectLiteralExpression(node)) {
      const value = (key: string) =>
        node.properties.flatMap((property) =>
          ts.isPropertyAssignment(property) && property.name.getText(tree) === key && isPlain(property.initializer) ? [property.initializer.text] : [],
        )[0];
      const [bg, text] = [value("bg"), value("text")];
      if (bg !== undefined && text !== undefined) add(node, bg, [text]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return out;
}

/** A Tailwind class split into its variant prefix ("" when it has none) and the utility. */
export function splitClass(name: string): { variant: string; utility: string } {
  let depth = 0;
  let cut = 0;
  for (let at = 0; at < name.length; at++) {
    if (name[at] === "[") depth++;
    else if (name[at] === "]") depth--;
    else if (name[at] === ":" && depth === 0) cut = at + 1;
  }
  return { variant: name.slice(0, cut), utility: name.slice(cut).replace(/^!|!$/g, "") };
}

const classesOf = (text: string) => text.split(/\s+/).filter(Boolean).map(splitClass);

/** The class strings of every source file whose text matches `mentions`. */
function scan(mentions: RegExp): ClassString[] {
  return SOURCES.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return mentions.test(source) ? classStrings(source, file) : [];
  });
}

/** The text colours a class string sets under one variant ("" for none): `{ name: "cream-50", alpha: 1 }`. */
export function textColours(text: string, under = ""): { name: string; alpha: number }[] {
  return classesOf(text).flatMap(({ variant, utility }) => {
    const match = variant === under ? utility.match(/^text-([a-z0-9-]+?)(?:\/(\d+))?$/) : null;
    return match && findToken(match[1]) ? [{ name: match[1], alpha: match[2] ? Number(match[2]) / 100 : 1 }] : [];
  });
}

export interface FillPair {
  where: string;
  fill: string;
  text: string;
  ratio: number;
}

/**
 * Each solid `bg-{fill}` in the entry, paired with the text colour set beside
 * it. The string that holds the fill speaks first; when it sets no text colour
 * the strings applied with it do. A fill with no text colour anywhere (a dot,
 * a bar) yields nothing.
 */
export function fillPairs(entry: ClassString, fills: readonly string[]): FillPair[] {
  const fillsIn = (text: string) =>
    classesOf(text).flatMap(({ variant, utility }) => (variant === "" && utility.startsWith("bg-") && fills.includes(utility.slice(3)) ? [utility.slice(3)] : []));
  const pairs: FillPair[] = [];
  const pair = (holder: string, others: string[]) => {
    for (const fill of fillsIn(holder)) {
      const own = textColours(holder);
      for (const { name, alpha } of own.length ? own : others.flatMap((other) => textColours(other))) {
        const ratio = contrast(blend(token(name), alpha, token(fill)), token(fill));
        pairs.push({ where: entry.where, fill, text: alpha === 1 ? name : `${name}/${alpha * 100}`, ratio });
      }
    }
  };
  pair(entry.text, entry.companions);
  for (const companion of entry.companions) pair(companion, [entry.text]);
  return pairs;
}

test("classStrings reads strings, templates, concatenations and bg/text objects, never comments", () => {
  const found = classStrings(
    [
      "// bg-good text-ink in a comment",
      'const a = <p className="bg-good',
      '   text-cream-50">it\'s {/* bg-fair text-white */} here</p>;',
      "const b = `px-2 ${on ? \"bg-great text-cream-50\" : \"bg-fair text-ink\"} rounded`;",
      'const c = "border " + "bg-poor " + "text-cream-50";',
      'const d = { bg: "bg-fair", text: "text-bark-dk", label: "FAIR" };',
      "const e = `rounded bg-poor ${on ? \"text-white\" : \"text-cream\"}`;",
    ].join("\n"),
    "x.tsx",
  );
  assert.deepEqual(found.find((entry) => entry.text.startsWith("bg-good\n")), { where: "x.tsx:2", text: "bg-good\n   text-cream-50", companions: [] });
  assert.deepEqual(found.find((entry) => entry.text.startsWith("px-2")), { where: "x.tsx:4", text: "px-2   rounded", companions: ["bg-great text-cream-50", "bg-fair text-ink"] });
  assert.deepEqual(found.find((entry) => entry.text.startsWith("border  ")), { where: "x.tsx:5", text: "border  bg-poor  text-cream-50", companions: [] });
  assert.deepEqual(found.find((entry) => entry.where === "x.tsx:6" && entry.companions.length > 0), { where: "x.tsx:6", text: "bg-fair", companions: ["text-bark-dk"] });
  assert.equal(found.some((entry) => /comment|bg-fair text-white/.test(entry.text)), false);

  // One pair per form: the JSX string, the two template branches, the `+`
  // chain, the bg/text object, and a fill in a template's fixed text whose
  // text colour is in its branches.
  const pairs = found.flatMap((entry) => fillPairs(entry, RATINGS)).map(({ fill, text }) => `${text} on ${fill}`);
  assert.deepEqual([...new Set(pairs)].sort(), ["bark-dk on fair", "cream on poor", "cream-50 on good", "cream-50 on great", "cream-50 on poor", "ink on fair", "white on poor"]);
});

test("splitClass and textColours tell a variant, an alpha and a text size apart", () => {
  assert.deepEqual(splitClass("bg-good"), { variant: "", utility: "bg-good" });
  assert.deepEqual(splitClass("md:hover:bg-alpen"), { variant: "md:hover:", utility: "bg-alpen" });
  assert.deepEqual(splitClass("[&:hover]:text-ink"), { variant: "[&:hover]:", utility: "text-ink" });
  assert.deepEqual(splitClass("!text-ink"), { variant: "", utility: "text-ink" });
  assert.deepEqual(textColours("text-sm text-[11px] text-cream-50 hover:text-ink text-ink/80 text-center"), [
    { name: "cream-50", alpha: 1 },
    { name: "ink", alpha: 0.8 },
  ]);
  assert.deepEqual(textColours("text-cream-50 hover:text-ink", "hover:"), [{ name: "ink", alpha: 1 }]);
});

// ── 17a: the rating fills ────────────────────────────────────────────────────

test("the chip text of every rating clears AA on its fill", () => {
  assert.ok(contrast(token("cream-50"), token("great")) >= AA_TEXT);
  assert.ok(contrast(token("cream-50"), token("good")) >= AA_TEXT, "GOOD: cream-50 on the moss");
  assert.ok(contrast(token("ink"), token("fair")) >= AA_TEXT);
  assert.ok(contrast(token("cream-50"), token("poor")) >= AA_TEXT);
  // What the audit measured, and what the darker moss gives.
  assert.equal(contrast(token("cream-50"), "#6d8a4a").toFixed(2), "3.56");
  assert.equal(contrast(token("cream-50"), token("good")).toFixed(2), "4.73");
});

test("every class string that puts text on a rating fill uses a pair that clears AA", () => {
  const pairs = scan(/\bbg-(?:great|good|fair|poor)\b/).flatMap((entry) => fillPairs(entry, RATINGS));
  for (const rating of RATINGS) assert.ok(pairs.some((found) => found.fill === rating), `no bg-${rating} chip found: the scan is not reading the class maps`);
  assert.deepEqual(
    pairs.filter((found) => found.ratio < AA_TEXT).map((found) => `${found.where}: text-${found.text} on bg-${found.fill} is ${found.ratio.toFixed(2)}:1`),
    [],
  );
});

test("the --pc-* variables in app/globals.css carry the Tailwind hexes", () => {
  const css = readFileSync("app/globals.css", "utf8");
  const variables = [...css.matchAll(/^\s*--pc-([a-z0-9-]+):\s*(#[0-9a-f]{6});/gm)].map((match) => [match[1], match[2]] as const);
  assert.ok(variables.length >= 20, "the :root colour block was not read");
  for (const [name, hex] of variables) {
    // The focus ring is a CSS-only colour with no Tailwind class.
    if (name === "focus") continue;
    assert.equal(hex, token(name), `--pc-${name} in app/globals.css and "${name}" in tailwind.config.ts differ`);
  }
  assert.match(readFileSync("docs/design-system/tokens.css", "utf8"), new RegExp(`--pc-good:\\s*${token("good")};`));
});

test("the map paints each rating in its token colour, with a readout that clears AA", () => {
  const view = readFileSync("components/map/MapView.tsx", "utf8");
  const tokens = RATINGS.map((rating) => token(rating));

  // Markers: the `match` on headlineRating (the Snow Score's word, or the conditions rating's).
  const marker = view.match(/"great", "(#[0-9a-f]{6})", "good", "(#[0-9a-f]{6})", "fair", "(#[0-9a-f]{6})", "poor", "(#[0-9a-f]{6})"/);
  assert.deepEqual(marker?.slice(1), tokens, "MapView marker fills");

  // Clusters: a fill and a count colour per dominant rating, each named in a
  // trailing comment ("good → moss" on the fill, "good → cream" on the count).
  const cluster = [...view.matchAll(/"(#[0-9a-f]{6})",?\s*\/\* (great|good|fair|poor) → ([a-z-]+) \*\//g)];
  const clusterFills = cluster.filter((match) => !["cream", "ink"].includes(match[3]));
  const clusterCounts = cluster.filter((match) => ["cream", "ink"].includes(match[3]));
  assert.deepEqual(clusterFills.map((match) => match[2]), RATINGS, "MapView cluster fills");
  assert.deepEqual(clusterFills.map((match) => match[1]), tokens, "MapView cluster fills");
  assert.deepEqual(clusterCounts.map((match) => match[2]), RATINGS, "MapView cluster count colours");

  // The on-marker number: ink on FAIR, cream-50 on the other three.
  const readout = view.match(/\["match", \["get", "headlineRating"\], "fair", "(#[0-9a-f]{6})", "(#[0-9a-f]{6})"\]/);
  assert.ok(readout, "MapView marker text colours");
  RATINGS.forEach((rating, at) => {
    const onMarker = contrast(rating === "fair" ? readout[1] : readout[2], token(rating));
    assert.ok(onMarker >= AA_TEXT, `map readout on ${rating} is ${onMarker.toFixed(2)}:1`);
    const onCluster = contrast(clusterCounts[at][1], token(rating));
    assert.ok(onCluster >= AA_TEXT, `cluster count on ${rating} is ${onCluster.toFixed(2)}:1`);
  });

  // Legend: the open list and the four dots on the collapsed button.
  const legend = readFileSync("components/map/MapLegend.tsx", "utf8");
  assert.deepEqual([...legend.matchAll(/\{ color: "(#[0-9a-f]{6})", label: "(?:Great|Good|Fair|Poor)" \}/g)].map((match) => match[1]), tokens, "MapLegend swatches");
  assert.deepEqual([...legend.matchAll(/<circle cx="\d" cy="\d" r="2" fill="(#[0-9a-f]{6})"/g)].map((match) => match[1]), tokens, "MapLegend button dots");

  assert.deepEqual(RATINGS.map(conditionColor), tokens, "lib/map-utils conditionColor");
});

// ── 17b: text on the alpen fills ─────────────────────────────────────────────

const LIGHT_TEXT = ["cream-50", "cream", "white", "snow"];

/**
 * The variants ("" for none, "hover:", …) under which a class string sets
 * cream or white text on solid bright alpen. A fill that arrives with a
 * variant and no text colour of its own keeps the resting text colour. A
 * translucent tint (bg-alpen/10) is not judged: its colour depends on what is
 * behind it.
 */
export function lightTextOnBrightAlpen(text: string): string[] {
  const light = (under: string) => textColours(text, under).some(({ name }) => LIGHT_TEXT.includes(name));
  return classesOf(text)
    .filter(({ utility }) => utility === "bg-alpen" || utility === "bg-alpenglow")
    .map(({ variant }) => variant)
    .filter((variant) => light(variant) || (variant !== "" && textColours(text, variant).length === 0 && light("")));
}

// A cream icon is a graphic and needs 3:1, which bright alpen gives (3.62:1).
// The one such control: the round remove button of a compare column, on hover.
// `holds` names that button's class string. Naming only the file let any text
// button in ComparePage with the same hover through.
const ICON_ONLY_ON_BRIGHT_ALPEN = [
  { file: "components/compare/ComparePage.tsx", variant: "hover:", holds: "w-11 h-11 flex items-center justify-center rounded-full" },
];

/**
 * The class strings that set cream or white text on bright alpen: `offenders`,
 * and `allowed` for the icon-only controls of ICON_ONLY_ON_BRIGHT_ALPEN.
 */
export function lightOnBrightAlpen(entries: ClassString[]): { offenders: string[]; allowed: string[] } {
  const offenders = new Set<string>();
  const allowed = new Set<string>();
  for (const entry of entries) {
    const file = entry.where.replace(/:\d+$/, "");
    for (const text of [entry.text, ...entry.companions.map((companion) => `${entry.text} ${companion}`)]) {
      for (const variant of lightTextOnBrightAlpen(text)) {
        if (ICON_ONLY_ON_BRIGHT_ALPEN.some((icon) => icon.file === file && icon.variant === variant && text.includes(icon.holds))) allowed.add(entry.where);
        else offenders.add(`${entry.where}: ${variant}bg-alpen with cream or white text (3.62:1); use bg-alpen-dk`);
      }
    }
  }
  return { offenders: [...offenders], allowed: [...allowed] };
}

test("cream and white text clear AA on alpen-dk and cannot on bright alpen", () => {
  for (const name of LIGHT_TEXT) {
    const onDark = contrast(token(name), token("alpen-dk"));
    const onBright = contrast(token(name), token("alpen"));
    assert.ok(onDark >= AA_TEXT, `${name} on alpen-dk is ${onDark.toFixed(2)}:1`);
    // The reason for the scan below. If bright alpen ever carries one of these, the scan can go.
    assert.ok(onBright < AA_TEXT, `${name} on alpen is ${onBright.toFixed(2)}:1`);
  }
  assert.equal(contrast(token("cream-50"), token("alpen")).toFixed(2), "3.62");
  assert.equal(contrast(token("cream-50"), token("alpen-dk")).toFixed(2), "5.60");
  // A cream icon on bright alpen is a graphic: 3:1.
  assert.ok(contrast(token("cream-50"), token("alpen")) >= 3);
});

test("lightTextOnBrightAlpen reads the text colour that applies with the fill", () => {
  assert.deepEqual(lightTextOnBrightAlpen("px-5 bg-alpen text-cream-50"), [""]);
  assert.deepEqual(lightTextOnBrightAlpen("border-ink bg-alpen\n   px-6 text-[13px] text-white"), [""]);
  assert.deepEqual(lightTextOnBrightAlpen("bg-alpenglow text-snow/90"), [""]);
  assert.deepEqual(lightTextOnBrightAlpen("bg-cream-50 text-ink hover:bg-alpen hover:text-cream-50"), ["hover:"]);
  assert.deepEqual(lightTextOnBrightAlpen("bg-ink text-cream-50 hover:bg-alpen"), ["hover:"]);
  assert.deepEqual(lightTextOnBrightAlpen("bg-ink text-cream-50 hover:bg-alpen hover:text-ink"), []);
  assert.deepEqual(lightTextOnBrightAlpen("bg-cream-50 text-ink hover:bg-alpen"), []);
  assert.deepEqual(lightTextOnBrightAlpen("bg-alpen-dk text-cream-50"), []);
  assert.deepEqual(lightTextOnBrightAlpen("bg-alpen/10 text-cream-50"), []);
  assert.deepEqual(lightTextOnBrightAlpen("bg-alpen rounded-full h-2 w-2"), []);
  assert.deepEqual(lightTextOnBrightAlpen("text-cream-50 hover:bg-alpen-dk border-alpen"), []);
});

test("the icon-only allowance covers one class string, not its file", () => {
  const round = "relative z-10 shrink-0 w-11 h-11 flex items-center justify-center rounded-full bg-cream-50 text-ink hover:bg-alpen hover:text-cream-50";
  const source = [
    `<button className="${round}"><X size={14} /></button>`,
    '<button className="px-4 py-2 rounded-full bg-cream-50 text-ink hover:bg-alpen hover:text-cream-50">Clear all</button>',
  ].join("\n");
  assert.deepEqual(lightOnBrightAlpen(classStrings(source, "components/compare/ComparePage.tsx")), {
    offenders: ["components/compare/ComparePage.tsx:2: hover:bg-alpen with cream or white text (3.62:1); use bg-alpen-dk"],
    allowed: ["components/compare/ComparePage.tsx:1"],
  });
  // The same button in a file the list does not name, or filled at rest, is an offender.
  assert.equal(lightOnBrightAlpen(classStrings(source, "components/compare/CompareBar.tsx")).offenders.length, 2);
  assert.equal(lightOnBrightAlpen(classStrings(`<b className="${round.replace("bg-cream-50 text-ink", "bg-alpen text-cream-50")}" />`, "components/compare/ComparePage.tsx")).offenders.length, 1);
});

test("no class string sets cream or white text on bright alpen", () => {
  const { offenders, allowed } = lightOnBrightAlpen(scan(/\bbg-alpen(?:glow)?\b/));
  assert.deepEqual(offenders, []);
  // One control per entry: none means the entry is stale, two that it lets a second control through.
  assert.equal(allowed.length, ICON_ONLY_ON_BRIGHT_ALPEN.length, `icon-only controls on bright alpen: ${allowed.join(", ") || "none found"}`);
});

test("every class string that puts text on alpen-dk uses a pair that clears AA", () => {
  const pairs = scan(/\bbg-alpen-dk\b/).flatMap((entry) => fillPairs(entry, ["alpen-dk"]));
  assert.ok(pairs.length > 0, "the scan is not reading the alpen-dk class strings");
  assert.deepEqual(
    pairs.filter((found) => found.ratio < AA_TEXT).map((found) => `${found.where}: text-${found.text} on bg-${found.fill} is ${found.ratio.toFixed(2)}:1`),
    [],
  );
});

// ── 17c: alpen text on ink ───────────────────────────────────────────────────

// alpen-50 is the on-ink tint of the accent: 2.79:1 on cream. A file belongs
// here only when the text it colours with alpen-50 sits on ink.
const ON_INK_FILES = ["components/home/PowderTicker.tsx", "components/layout/Header.tsx"];

/** Class strings of a file that colour something with `{prefix}-{colour}`, any variant, any alpha. */
function stringsUsing(file: string, colour: string, source = readFileSync(file, "utf8")): string[] {
  const uses = new RegExp(`^[a-z]+-${colour}(?:/\\d+)?$`);
  return classStrings(source, file)
    .map((entry) => entry.text)
    .filter((text) => classesOf(text).some(({ utility }) => uses.test(utility)));
}

/** Class strings of a file that set bright alpen as a text colour: at rest or under a variant (hover:, md:), at any alpha. */
function brightAlpenText(file: string, source?: string): string[] {
  return stringsUsing(file, "alpen", source).filter((text) => classesOf(text).some(({ utility }) => /^text-alpen(?:\/\d+)?$/.test(utility)));
}

/**
 * The fills, other than solid ink, that can sit behind `text-{colour}` (at any
 * alpha) in a file: the colour fills, at rest or under a variant, of each
 * class string that sets the colour, together with
 *  - every branch of the template, when its fixed classes set the colour: the
 *    fixed classes apply with each branch;
 *  - the template's fixed classes, when one branch sets it. The other branch's
 *    fill never applies with that branch.
 * A fill is `bg-` plus a palette colour or an arbitrary value; `bg-transparent`,
 * `bg-none` and `bg-clip-text` paint nothing behind the text.
 */
function fillsBehindText(file: string, colour: string, source = readFileSync(file, "utf8")): string[] {
  const setsColour = new RegExp(`^text-${colour}(?:/\\d+)?$`);
  const sets = (text: string) => classesOf(text).some(({ utility }) => setsColour.test(utility));
  const isFill = (utility: string) =>
    utility.startsWith("bg-") && utility !== "bg-ink" && (utility.startsWith("bg-[") || findToken(utility.slice(3).replace(/\/\d+$/, "")) !== null);
  const fills = (text: string) => classesOf(text).flatMap(({ variant, utility }) => (isFill(utility) ? [variant + utility] : []));
  const found = classStrings(source, file).flatMap((entry) => [
    ...(sets(entry.text) ? [...fills(entry.text), ...entry.companions.flatMap(fills)] : []),
    ...entry.companions.filter(sets).flatMap((branch) => [...fills(entry.text), ...fills(branch)]),
  ]);
  return [...new Set(found)];
}

test("alpen-50 clears AA on ink, where alpen does not, and is no paper colour", () => {
  assert.ok(contrast(token("alpen-50"), token("ink")) >= AA_TEXT);
  assert.equal(contrast(token("alpen-50"), token("ink")).toFixed(2), "4.70");
  assert.equal(contrast(token("alpen"), token("ink")).toFixed(2), "4.06");
  // On the cream-50/10 pill of a hovered nav item even the tint falls short,
  // which is why the current page's item has no pill.
  assert.ok(contrast(token("alpen-50"), blend(token("cream-50"), 0.1, token("ink"))) < AA_TEXT);
  for (const paper of ["cream", "cream-50", "cream-dk"]) {
    assert.ok(contrast(token("alpen-50"), token(paper)) < AA_TEXT, `alpen-50 must stay off ${paper}`);
  }
  assert.match(readFileSync("docs/design-system/tokens.css", "utf8"), new RegExp(`--pc-alpen-50:\\s*${token("alpen-50")};`));
});

test("alpen-50 is used on the ink bars and nowhere else", () => {
  const users = SOURCES.filter((file) => readFileSync(file, "utf8").includes("alpen-50") && stringsUsing(file, "alpen-50").length > 0);
  assert.deepEqual(users.sort(), ON_INK_FILES);
});

test("brightAlpenText and fillsBehindText read variants and a template's fixed classes", () => {
  // A variant does not make it another colour.
  assert.deepEqual(brightAlpenText("x.tsx", '<a className="text-cream-50 hover:bg-cream-50/10 hover:text-alpen" />'), ["text-cream-50 hover:bg-cream-50/10 hover:text-alpen"]);
  assert.deepEqual(brightAlpenText("x.tsx", '<b className="text-cream-50 md:text-alpen/80" />'), ["text-cream-50 md:text-alpen/80"]);
  assert.deepEqual(brightAlpenText("x.tsx", '<i className="h-2 w-2 bg-alpen" /><b className="text-alpen-50 border-alpen" /><u className="text-alpen-dk" />'), []);

  // The phone menu's link as the header writes it: the pill is in the other branch.
  const link = (fixed: string, current: string) => "<a className={`" + fixed + " ${on ? \"" + current + "\" : \"text-cream-50 hover:bg-cream-50/10\"}`} />";
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", link("px-4 py-3 rounded-full", "text-alpen-50")), []);
  // A pill moved into the fixed classes sits behind the current page too, and so does one in its own branch.
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", link("px-4 py-3 rounded-full hover:bg-cream-50/10", "text-alpen-50")), ["hover:bg-cream-50/10"]);
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", link("px-4 py-3 rounded-full", "text-alpen-50 bg-cream-50/10")), ["bg-cream-50/10"]);
  // Solid ink is the surface the tint is for.
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", '<p className="bg-ink text-alpen-50" /><p className="bg-ink/90 text-alpen-50" />'), ["bg-ink/90"]);

  // The tint in the fixed classes meets the fill of every branch.
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", link("px-4 py-3 text-alpen-50", "bg-cream-50/10")), ["bg-cream-50/10", "hover:bg-cream-50/10"]);
  // The tint at an alpha is still the tint.
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", '<a className="text-alpen-50/90 bg-cream-50/10" />'), ["bg-cream-50/10"]);
  // A bg- utility that paints no colour is not a fill; an arbitrary colour is.
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", '<a className="text-alpen-50 bg-transparent bg-none bg-clip-text" />'), []);
  assert.deepEqual(fillsBehindText("x.tsx", "alpen-50", '<a className="text-alpen-50 bg-[#3a2c1e]" />'), ["bg-[#3a2c1e]"]);
});

test("the ink header and ticker set no small text in bright alpen", () => {
  // The ticker: label, snowflake and numbers are all the tint.
  assert.deepEqual(brightAlpenText("components/home/PowderTicker.tsx"), []);
  // The header: only the logotype, 20 to 22px black italic, which is large text (3:1).
  assert.deepEqual(brightAlpenText("components/layout/Header.tsx"), ["text-alpen"]);
  assert.match(readFileSync("components/layout/Header.tsx", "utf8"), /<span className="text-alpen">Cam<\/span>/);
  // The current page's link is the tint alone, with no tinted pill behind it:
  // none in its own branch, none in the fixed classes of the link it is a branch of.
  assert.deepEqual(stringsUsing("components/layout/Header.tsx", "alpen-50"), ["text-alpen-50", "text-alpen-50"]);
  for (const file of ON_INK_FILES) assert.deepEqual(fillsBehindText(file, "alpen-50"), [], file);
});

test("the ticker's label, snowflake and numbers render in the on-ink tint", () => {
  const html = renderToStaticMarkup(createElement(PowderTicker, { rows: [{ slug: "alta", name: "Alta", snow24h: 12, modelEstimate: false }] }));
  assert.match(html, /<span class="[^"]*\btext-alpen-50\b[^"]*">Pow day<\/span>/);
  assert.match(html, /<span class="[^"]*\btext-alpen-50\b[^"]*">\+12″<\/span>/);
  // The snowflake is decoration: tinted like the numbers, hidden from screen readers.
  assert.match(html, /<span aria-hidden="true" class="text-alpen-50 text-lg leading-none">❄<\/span>/);
  assert.doesNotMatch(html, /class="[^"]*\btext-alpen(?!-50)/);
});

// The header reads the session in an effect only; any well-formed values do.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

/** The header as the server sends it for a visitor on `pathname`. */
async function headerHtml(pathname: string): Promise<string> {
  const { Header } = await import("../components/layout/Header");
  return renderWithRouter(createElement(Header), { pathname });
}

test("the current page's nav link carries aria-current and the on-ink tint", async () => {
  const html = await headerHtml("/compare");
  const links = [...html.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)].map((match) => ({ attributes: match[1], label: match[2] }));
  const current = links.filter((link) => /aria-current=/.test(link.attributes));
  assert.deepEqual(current.map((link) => link.label), ["Compare"]);
  assert.match(current[0].attributes, /aria-current="page"/);
  assert.match(current[0].attributes, /class="[^"]*\btext-alpen-50\b/);
  assert.doesNotMatch(current[0].attributes, /\bbg-cream-50\/10\b/, "no pill behind the current page");
  // Every other nav link is cream, not alpen.
  const other = links.find((link) => link.label === "Snow Report");
  assert.ok(other);
  assert.match(other.attributes, /class="[^"]*\btext-cream-50\/80\b/);
  assert.doesNotMatch(other.attributes, /text-alpen/);

  // A page that is not a nav target marks nothing.
  assert.doesNotMatch(await headerHtml("/methodology"), /aria-current/);

  // The phone menu only renders while it is open, so its link is read from the source.
  const source = readFileSync("components/layout/Header.tsx", "utf8");
  assert.equal(source.match(/aria-current=\{pathname === link\.href \? "page" : undefined\}/g)?.length, 2, "desktop nav and phone menu");
});

// ── Small alpen text on paper ────────────────────────────────────────────────

/** The bright-alpen text classes of a file, variant included, in source order. */
function brightAlpenTextClasses(file: string): string[] {
  return brightAlpenText(file).flatMap((text) =>
    classesOf(text).flatMap(({ variant, utility }) => (/^text-alpen(?:\/\d+)?$/.test(utility) ? [variant + utility] : [])),
  );
}

/** A font-size class under 18.66px, the smallest size WCAG counts as large text when bold. */
const isSmallTextSize = (utility: string) =>
  /^text-(?:xs|sm|base|lg)$/.test(utility) || (/^text-\[(\d+(?:\.\d+)?)px\]$/.test(utility) && Number(utility.slice(6, -3)) < 18.66);

/**
 * Where a file sets bright alpen on small or faded text. Bright alpen is
 * 3.23:1 to 3.62:1 on the paper: enough for large display text, not for small
 * text, and an alpha takes it lower still. Each hit is the class string that
 * sets `text-alpen` at rest, at an alpha, or beside a small font size in the
 * same string or in the fixed classes of the template it is a branch of. A
 * hover colour on its own (`hover:text-alpen`) is not text at rest.
 */
export function smallBrightAlpenText(source: string, file = "inline.tsx"): string[] {
  const alpen = (text: string) => classesOf(text).filter(({ utility }) => /^text-alpen(?:\/\d+)?$/.test(utility));
  const small = (text: string) => classesOf(text).some(({ variant, utility }) => variant === "" && isSmallTextSize(utility));
  const hits: string[] = [];
  const check = (setter: string, alongside: string[], where: string) => {
    const found = alpen(setter);
    if (found.some(({ utility }) => utility.includes("/"))) hits.push(`${where}: ${setter} (alpha)`);
    else if (found.some(({ variant }) => variant === "") && [setter, ...alongside].some(small)) hits.push(`${where}: ${setter} (small text)`);
  };
  for (const entry of classStrings(source, file)) {
    check(entry.text, [], entry.where);
    for (const branch of entry.companions) check(branch, [entry.text], entry.where);
  }
  return [...new Set(hits)];
}

test("smallBrightAlpenText flags an alpha and a small size, and leaves display text and hover colours alone", () => {
  assert.deepEqual(smallBrightAlpenText('<b className="font-display font-black text-[24px] text-alpen" />'), []);
  assert.deepEqual(smallBrightAlpenText('<em className="text-alpen italic font-bold">resorts</em>'), []);
  assert.deepEqual(smallBrightAlpenText('<a className="hover:text-alpen transition-colors" />'), []);
  assert.equal(smallBrightAlpenText('<span className="ml-1.5 text-[10px] font-bold text-alpen/70" />').length, 1);
  assert.equal(smallBrightAlpenText('<span className="text-[11px] font-bold text-alpen" />').length, 1);
  assert.equal(smallBrightAlpenText('<span className="text-sm text-alpen" />').length, 1);
  // The size in a template's fixed classes counts for the branch that sets the colour.
  assert.equal(smallBrightAlpenText('<b className={`text-[10px] font-bold ${best ? "text-alpen" : "text-ink"}`} />').length, 1);
  assert.deepEqual(smallBrightAlpenText('<b className={`font-display text-[24px] ${best ? "text-alpen" : "text-ink"}`} />'), []);
});

test("small accent text on paper is alpen-dk: bright alpen falls short on both creams and on the leader tint", () => {
  // The compare table marks the leading value's cell with bg-alpen/10 over its cream-50 cell.
  const leaderTint = blend(token("alpen"), 0.1, token("cream-50"));
  for (const [name, paper] of [["cream", token("cream")], ["cream-50", token("cream-50")], ["the leader tint", leaderTint]]) {
    assert.ok(contrast(token("alpen-dk"), paper) >= AA_TEXT, `alpen-dk on ${name} is ${contrast(token("alpen-dk"), paper).toFixed(2)}:1`);
    assert.ok(contrast(token("alpen"), paper) < AA_TEXT, `alpen on ${name} is ${contrast(token("alpen"), paper).toFixed(2)}:1`);
  }
  assert.equal(contrast(token("alpen"), token("cream")).toFixed(2), "3.23");
  assert.equal(contrast(token("alpen"), token("cream-50")).toFixed(2), "3.62");
  assert.equal(contrast(token("alpen-dk"), token("cream")).toFixed(2), "4.99");
  assert.equal(contrast(token("alpen-dk"), token("cream-50")).toFixed(2), "5.60");
  assert.equal(contrast(token("alpen-dk"), leaderTint).toFixed(2), "4.97");
  // What the 10px leader mark was: alpen at 70 % on that tint.
  assert.equal(contrast(blend(token("alpen"), 0.7, leaderTint), leaderTint).toFixed(2), "2.27");
});

test("the webcam health word and the compare leader mark are not bright alpen", () => {
  // components/resort/WebcamGrid.tsx: "Offline at last check" / "Link failing at last check", 11px.
  assert.deepEqual(brightAlpenTextClasses("components/resort/WebcamGrid.tsx"), []);
  assert.ok(stringsUsing("components/resort/WebcamGrid.tsx", "alpen-dk").includes("text-alpen-dk"), "the offline word's tone");

  // components/compare/ComparePage.tsx. What stays bright is not small text: the
  // resort link's hover colour, the leader's 24px black numeral and "resorts" in
  // the display heading. The 10px mark beside the numeral is alpen-dk. The rule,
  // not the list, is checked, so adding or removing a display use needs no edit here.
  const compare = "components/compare/ComparePage.tsx";
  assert.deepEqual(smallBrightAlpenText(readFileSync(compare, "utf8"), compare), []);
  assert.equal(stringsUsing(compare, "alpen-dk").filter((text) => /(^|\s)text-\[10px\](\s|$)/.test(text)).length, 1, "the leader mark");
  // 4.97:1 holds on the cream-50 cell the tint is painted over (on cream it would be 4.46:1).
  assert.match(readFileSync(compare, "utf8"), /className=\{`bg-cream-50 border-dashed border-bark [^`]*`\}\s*>\s*<StatCell /);
  assert.ok(contrast(token("alpen-dk"), blend(token("alpen"), 0.1, token("cream"))) < AA_TEXT);
});
