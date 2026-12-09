import { test } from "node:test";
import assert from "node:assert/strict";
import { CAM_PROMPT_LIVE, camLive, camPlayPrompt, dashboardCamBadge, openedCamBadge } from "./cam-health";
import { camLive as camLiveFromSerializer } from "./public-api/serialize";

const CHECKED = "2026-12-08T12:00:00Z";

test("camLive: null until checked, false on any failure or auto-disable, true on a clean probe", () => {
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 0, last_checked_at: null }), null);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 0, last_checked_at: CHECKED }), true);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 1, last_checked_at: CHECKED }), false);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 2, last_checked_at: CHECKED }), false);
  // The health check's "failed, not counted" mark (an off-season dark stream).
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: -1, last_checked_at: CHECKED }), false);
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

test("openedCamBadge: live only for a player that passed its probe; an operator still is a still; nothing else gets a badge", () => {
  const cam = (embed_type: "youtube" | "iframe" | "image" | "link", over: { consecutive_failures?: number; last_checked_at?: string | null; auto_disabled?: boolean } = {}) => ({
    embed_type,
    auto_disabled: false,
    consecutive_failures: 0,
    last_checked_at: CHECKED as string | null,
    ...over,
  });
  assert.equal(openedCamBadge(cam("youtube")), "live");
  assert.equal(openedCamBadge(cam("iframe")), "live");
  for (const type of ["youtube", "iframe"] as const) {
    assert.equal(openedCamBadge(cam(type, { consecutive_failures: 1 })), null);
    assert.equal(openedCamBadge(cam(type, { consecutive_failures: -1 })), null);
    assert.equal(openedCamBadge(cam(type, { last_checked_at: null })), null);
    assert.equal(openedCamBadge(cam(type, { auto_disabled: true })), null);
  }
  // PeakCam does not know how old an operator's still is, healthy probe or not.
  assert.equal(openedCamBadge(cam("image")), "still");
  assert.equal(openedCamBadge(cam("image", { consecutive_failures: 2 })), "still");
  assert.equal(openedCamBadge(cam("image", { last_checked_at: null })), "still");
  assert.equal(openedCamBadge(cam("link")), null);
});

// review r3-1: the dashboard tile mounts players by itself and badged every one "Live" with a pulsing dot,
// whatever the health check said; a still that 404ed turned an "Auto" tile into a "Live" one.
test("dashboardCamBadge: live needs a mounted player, a passed probe and a still that did not fail", () => {
  const state = { playerMounted: true, health: true as boolean | null, stillFailed: false, stillShown: true, refreshingStill: false };
  assert.equal(dashboardCamBadge(state), "live");
  // A player with no still endpoint is judged on health alone.
  assert.equal(dashboardCamBadge({ ...state, stillShown: false }), "live");
  // A failed or missing probe, or a still that just failed, takes the word away: no badge on a mounted player.
  assert.equal(dashboardCamBadge({ ...state, health: false }), null);
  assert.equal(dashboardCamBadge({ ...state, health: null }), null);
  assert.equal(dashboardCamBadge({ ...state, stillFailed: true, stillShown: false }), null);
  // No player: the picture on screen is named for what it is.
  assert.equal(dashboardCamBadge({ ...state, playerMounted: false, refreshingStill: true }), "still");
  assert.equal(dashboardCamBadge({ ...state, playerMounted: false, refreshingStill: false }), "preview");
  // A healthy probe does not make an operator's still live.
  assert.equal(dashboardCamBadge({ playerMounted: false, health: true, stillFailed: false, stillShown: true, refreshingStill: true }), "still");
  // Nothing on screen: nothing to name.
  assert.equal(dashboardCamBadge({ ...state, playerMounted: false, stillShown: false, stillFailed: true }), null);
  // Exhaustive: "live" exactly when all three hold.
  for (const playerMounted of [true, false]) for (const health of [true, false, null]) for (const stillFailed of [true, false]) for (const stillShown of [true, false]) for (const refreshingStill of [true, false]) {
    const badge = dashboardCamBadge({ playerMounted, health, stillFailed, stillShown, refreshingStill });
    assert.equal(badge === "live", playerMounted && health === true && !stillFailed);
  }
});
