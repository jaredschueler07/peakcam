// A motion `initial` prop is written into the element's inline style on the
// server, and `animate` / `whileInView` only run after hydration. So
// `initial={{ opacity: 0 }}` ships content that stays invisible without JS,
// during a slow hydration, and (when the reveal depends on a hook that flips
// after hydration) sometimes for good. The homepage hero, the first twelve
// resort cards and the live-feed tiles shipped that way until audit #11.
//
// The rule: no element carries a hidden start state in server HTML. An
// entrance is a CSS keyframe that describes the start only, with `backwards`
// fill, behind `motion-safe:` (tailwind.config.ts "hero-*" / "enter-rise").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/** The object literals passed inline to an `initial` prop: `initial={{ ... }}`. */
export function initialLiterals(source: string): string[] {
  return [...source.matchAll(/\binitial=\{\{([^}]*)\}\}/g)].map((match) => match[1]);
}

/** True when the literal starts the element below full opacity. */
export function hidesAtStart(literal: string): boolean {
  const opacity = literal.match(/\bopacity:\s*([^,\s}]+)/);
  if (!opacity) return false;
  const value = Number(opacity[1]);
  // A non-literal opacity (a variable) cannot be proven visible, so it fails too.
  return !Number.isFinite(value) || value < 1;
}

test("hidesAtStart tells a hidden start state from a visible one", () => {
  assert.equal(hidesAtStart(" opacity: 0, y: 20 "), true);
  assert.equal(hidesAtStart(" opacity: 0.3, y: 20 "), true);
  assert.equal(hidesAtStart(" opacity: .3 "), true);
  assert.equal(hidesAtStart(" opacity: hidden ? 0 : 1 "), true);
  assert.equal(hidesAtStart(" opacity: 1 "), false);
  assert.equal(hidesAtStart(" y: 20 "), false);
  assert.deepEqual(initialLiterals('<motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1 }} />'), [" opacity: 0, y: 20 "]);
  assert.deepEqual(initialLiterals('<motion.div\n  initial={{\n    opacity: 0.3,\n  }}\n/>'), ["\n    opacity: 0.3,\n  "]);
});

test("no component hides server-rendered content with a motion initial prop", () => {
  const offenders: string[] = [];
  for (const file of [...tsxFiles("components"), ...tsxFiles("app")]) {
    const source = readFileSync(file, "utf8");
    for (const literal of initialLiterals(source)) {
      if (hidesAtStart(literal)) offenders.push(`${file}: initial={{${literal}}}`);
    }
    // The helper that returned a hidden `initial` for cards and tiles is gone;
    // an `initial` fed from a variable would bring the same defect back unseen.
    for (const match of source.matchAll(/\binitial=\{(?!\{)([^}]*)\}/g)) {
      if (match[1].trim() !== "false") offenders.push(`${file}: initial={${match[1]}} (pass a literal or false)`);
    }
    // A variant label hides its start state in another object, out of this scan's sight.
    for (const match of source.matchAll(/\binitial="[^"]*"/g)) {
      offenders.push(`${file}: ${match[0]} (pass a literal or false)`);
    }
  }
  assert.deepEqual(offenders, []);
});
