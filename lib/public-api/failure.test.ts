import assert from "node:assert/strict";
import { test } from "node:test";
import { publicFailure } from "./failure";

test("public API failures correlate to redacted diagnostics without exposing backend messages", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const ids = new Set<string>();
  for (const code of ["catalogue_unavailable", "handler_failed"] as const) {
    const result = publicFailure(code, new Error("private database details"));
    assert.equal(result.error, code);
    assert.match(result.requestId, /^[a-f0-9-]{36}$/);
    ids.add(result.requestId);
    const args = log.mock.calls.at(-1)?.arguments;
    assert.ok(JSON.stringify(args).includes(result.requestId));
    assert.doesNotMatch(JSON.stringify([result, args]), /private database details/);
  }
  assert.equal(ids.size, 2);
});
