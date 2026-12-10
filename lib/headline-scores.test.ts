import { test, before } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { headlineRating } from "./headline-rating";
import { toHeadlineScore, toHeadlineScoreIndex } from "./headline-score-rows";
import type * as HeadlineScores from "./headline-scores";
import { computeScore, type ScoreInput } from "./score";
import type { ResortScoreRow } from "./types";

// lib/headline-scores.ts imports lib/supabase.ts, which throws at import
// without its env vars and reads a Next runtime global. Nothing here reaches
// the network: every call passes its own reader. Loaded in a `before` hook,
// as lib/supabase.test.ts does.
let loadHeadlineScores: typeof HeadlineScores.loadHeadlineScores;
let reexported: typeof HeadlineScores;

before(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
  (globalThis as typeof globalThis & { AsyncLocalStorage?: typeof AsyncLocalStorage }).AsyncLocalStorage ??= AsyncLocalStorage;
  reexported = await import("./headline-scores");
  ({ loadHeadlineScores } = reexported);
});

const INPUT: ScoreInput = {
  date: "2026-12-09",
  depth: { baseDepthIn: 48, pctOfNormal: 110, source: "snotel" },
  recent: { newSnow7dIn: 14, newSnow24hIn: 6, newSnow48hIn: 9, daysSinceSnow: 0, source: "snotel" },
  forecast: { total7dIn: 8, modelCount: 7 },
  quality: { tempMaxF3d: 28, tempSource: "snotel", tags: ["Powder Day"] },
  status: { value: "OPEN", source: "operator" },
};

/** What scripts/score-sync.ts writes for a computeScore() result. */
function storedRow(resortId: string, over: Partial<ScoreInput> = {}): ResortScoreRow {
  const result = computeScore({ ...INPUT, ...over });
  return JSON.parse(JSON.stringify({ resort_id: resortId, date: result.date, score: result.score, rating: result.rating, components: result.components, scored_by: result.scoredBy })) as ResortScoreRow;
}

const NO_REPORT: Partial<ScoreInput> = {
  depth: { baseDepthIn: null, pctOfNormal: null, source: "none" },
  recent: { newSnow7dIn: null, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: null, source: "none" },
};

// ── loadHeadlineScores ───────────────────────────────────────

test("loadHeadlineScores returns the light index of whatever the score read returns", async () => {
  const index = {
    "id-alta": storedRow("id-alta"),
    "id-shames": storedRow("id-shames", { status: { value: "PRE_SEASON", source: "profile" } }),
    "id-unsynced": storedRow("id-unsynced", NO_REPORT),
  };
  const scores = await loadHeadlineScores(async () => index);
  assert.deepEqual(scores, { "id-alta": toHeadlineScore(index["id-alta"]), "id-shames": toHeadlineScore(index["id-shames"]) });
  assert.equal(scores["id-shames"]?.status, "PRE_SEASON");
  // Light: no component text goes to the page.
  assert.doesNotMatch(JSON.stringify(scores), /basis|components/);
  // Before the first scoring run, or with the table missing, the read itself answers {}.
  assert.deepEqual(await loadHeadlineScores(async () => ({})), {});
  assert.deepEqual(await loadHeadlineScores(async () => null), {});
});

test("loadHeadlineScores fails soft to an empty index and says so in the log", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const failures: unknown[] = [new Error("fetch failed"), { code: "57014", message: "canceling statement due to statement timeout" }, "boom"];
  for (const failure of failures) {
    const scores = await loadHeadlineScores(async () => {
      throw failure;
    });
    assert.deepEqual(scores, {});
  }
  assert.equal(logged.mock.callCount(), failures.length);
  assert.match(String(logged.mock.calls[0].arguments[0]), /Snow Score index unreadable/);
  assert.equal(logged.mock.calls[0].arguments[1], "fetch failed");
  // An empty index is the state every surface already handles: each verdict is the labelled conditions rating.
  const scores = await loadHeadlineScores(async () => Promise.reject(new Error("down")));
  assert.deepEqual(headlineRating({ cond_rating: "fair" }, scores["id-alta"]), { kind: "conditions", rating: "fair" });
});

test("the module re-exports the converters, so a page needs one import", () => {
  assert.equal(reexported.toHeadlineScore, toHeadlineScore);
  assert.equal(reexported.toHeadlineScoreIndex, toHeadlineScoreIndex);
});

// ── Where the two modules may be imported ────────────────────

const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("the default read is getLatestScoresIndex, the index every other score surface reads", () => {
  const code = withoutComments(readFileSync("lib/headline-scores.ts", "utf8"));
  assert.match(code, /import \{ getLatestScoresIndex \} from "@\/lib\/supabase";/);
  assert.match(code, /loadHeadlineScores\(read: ScoreIndexReader = getLatestScoresIndex\)/);
  assert.doesNotMatch(code, /new Date|Date\.now/);
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path.split(sep).join("/")] : [];
  });
}

/** True when the source imports the named lib module, by alias or by relative path, statically or on demand. */
const imports = (source: string, module: string) => new RegExp(String.raw`(?:from\s+|import\(\s*)["'][^"']*/${module}["']`).test(source);

test("no client component imports either half: both would ship lib/score.ts to the browser", () => {
  const offenders = ["app", "components", "hooks"].flatMap(sourceFiles).filter((file) => {
    const source = withoutComments(readFileSync(file, "utf8"));
    return /^\s*["']use client["']/.test(source) && (imports(source, "headline-scores") || imports(source, "headline-score-rows"));
  });
  assert.deepEqual(offenders, [], "a client component takes its verdicts from lib/headline-rating.ts and the light index from its page");
});

test("inside lib/, only a module that already reads Supabase imports the loader", () => {
  // lib/headline-scores.ts throws at import without env vars. A pure module
  // (the API serializers, anything a test imports directly) takes the
  // converters from lib/headline-score-rows.ts.
  const offenders = sourceFiles("lib").filter((file) => {
    if (file === "lib/headline-scores.ts") return false;
    const source = withoutComments(readFileSync(file, "utf8"));
    return imports(source, "headline-scores") && !imports(source, "supabase");
  });
  assert.deepEqual(offenders, [], "import toHeadlineScore / toHeadlineScoreIndex from @/lib/headline-score-rows instead");
});
