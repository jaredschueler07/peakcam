import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isolatedParse, parserArgs } from "./parser-container";
import { runLiftieWorker } from "./liftie-local";

test("operator parsing uses immutable offline containers with no host mounts", async () => {
  assert.throws(() => parserArgs("latest"));
  const args = parserArgs("sha256:" + "1".repeat(64));
  for (const required of ["--network=none", "--pull=never", "--read-only", "--cap-drop=ALL", "--user=65534:65534"]) {
    assert.ok(args.includes(required));
  }
  assert.ok(!args.some((arg) => /^--(env|mount|volume)/.test(arg)));
  assert.equal(await isolatedParse({ id: "other", kind: "html", text: "" }, ["alta"]), null);
  assert.equal(await isolatedParse({ id: "alta", kind: "html", text: "x".repeat(4 * 1024 * 1024 + 1) }, ["alta"]), null);
});

test("offline parser runs recorded operator data over the restricted worker IPC", {
  skip: !process.env.PEAKCAM_PARSER_IMAGE,
}, async (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "peakcam-worker-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "scripts/liftie-worker");
  mkdirSync(dir, { recursive: true });
  const text = readFileSync("scripts/liftie-worker/fixtures/vail-keystone.html", "utf8");
  writeFileSync(join(dir, "worker.mjs"), `
    process.stdin.resume();
    process.once('message', ({ lifts }) => {
      if (lifts?.['Peru Express'] !== 'open' || lifts?.['Ruby Express'] !== 'scheduled') process.exit(2);
      process.disconnect();
    });
    process.send(${JSON.stringify({ id: "keystone", kind: "html", text })});
  `);
  const outcome = await runLiftieWorker(["keystone"], { root });
  assert.equal(outcome.exitCode, 0, outcome.stderrTail);
  const json = readFileSync("scripts/liftie-worker/fixtures/intrawest-winter-park.json", "utf8");
  const lifts = await isolatedParse({ id: "winter-park", kind: "json", text: json }, ["winter-park"]);
  assert.ok(lifts && typeof lifts === "object" && "Arrow" in lifts && lifts.Arrow === "open");
});
