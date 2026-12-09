import { test } from "node:test";
import assert from "node:assert/strict";
import { CAM_PROMPT_LIVE, camLive, camPlayPrompt } from "./cam-health";
import { camLive as camLiveFromSerializer } from "./public-api/serialize";

const CHECKED = "2026-12-08T12:00:00Z";

test("camLive: null until checked, false on any failure or auto-disable, true on a clean probe", () => {
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 0, last_checked_at: null }), null);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 0, last_checked_at: CHECKED }), true);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 1, last_checked_at: CHECKED }), false);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 2, last_checked_at: CHECKED }), false);
  assert.equal(camLive({ auto_disabled: true, consecutive_failures: 0, last_checked_at: null }), false);
  assert.equal(camLive({ auto_disabled: true, consecutive_failures: 0, last_checked_at: CHECKED }), false);
});

test("the public-API serializer re-exports the same rule, not a copy", () => {
  assert.equal(camLiveFromSerializer, camLive);
});

test("camPlayPrompt: a healthy cam with a working still keeps the text the e2e suite clicks", () => {
  // tests/e2e/mobile-flows.spec.ts: getByRole("button", { name: /Tap to load live cam/i }).
  assert.equal(CAM_PROMPT_LIVE, "Tap to load live cam");
  assert.deepEqual(camPlayPrompt(true, false), { text: "Tap to load live cam", claimLive: true });
});

test("camPlayPrompt: nothing but a passed probe plus a loaded still may say live", () => {
  assert.deepEqual(camPlayPrompt(false, false), { text: "Offline at last check · Tap to try", claimLive: false });
  assert.deepEqual(camPlayPrompt(null, false), { text: "Tap to load cam", claimLive: false });
  // A still that failed to load outranks the health word, whatever it was:
  // it is the newer evidence (the daily probe can be 24 h old).
  for (const health of [true, false, null]) {
    assert.deepEqual(camPlayPrompt(health, true), { text: "Preview unavailable · Tap to try", claimLive: false });
  }
  for (const health of [true, false, null]) {
    for (const stillDown of [true, false]) {
      const prompt = camPlayPrompt(health, stillDown);
      assert.equal(/\blive\b/i.test(prompt.text), prompt.claimLive, `${health}/${stillDown}: "${prompt.text}"`);
      assert.equal(prompt.claimLive, health === true && !stillDown);
      // Every state stays tappable: the tile is degraded, never hidden.
      assert.match(prompt.text, /Tap to /);
    }
  }
});
