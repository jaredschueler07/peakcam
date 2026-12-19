import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serializeJsonLd } from "./json-ld";

test("JSON-LD preserves strings and keys without raw HTML delimiters or line separators", () => {
  const source = { nested: [{ "A&B": "Mountain </ScRiPt> < > & \u2028\u2029 ⛷" }] };
  const json = serializeJsonLd(source);
  assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
  assert.deepEqual(JSON.parse(json), source);
});

test("every JSON-LD script uses the script-safe serializer", () => {
  let seen = 0;
  for (const root of ["app", "components"]) {
    for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!name.endsWith(".tsx")) continue;
      const file = join(root, name);
      const source = readFileSync(file, "utf8");
      for (const script of source.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>/g)) {
        seen++;
        assert.match(script[0], /__html:\s*serializeJsonLd\(/, file);
      }
    }
  }
  assert.ok(seen > 0);
});
