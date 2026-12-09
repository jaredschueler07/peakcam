import { test } from "node:test";
import assert from "node:assert/strict";
import { pickPreview, pickPreviewCandidates } from "../components/map/MapCamPreview";
import type { Cam } from "./types";

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1",
    resort_id: "r",
    name: "Summit",
    elevation: null,
    embed_type: "image",
    embed_url: "https://cams.example/summit.jpg",
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    // A probe that passed a minute ago still says nothing about the frame's age.
    last_checked_at: new Date().toISOString(),
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

const image = cam();
const brownrice = cam({ id: "br", embed_type: "iframe", embed_url: "https://player.brownrice.com/embed/vailch21" });
const ipcamlive = cam({ id: "ipc", embed_type: "iframe", embed_url: "https://g3.ipcamlive.com/player/player.php?alias=laguna" });
const youtube = cam({ id: "yt", embed_type: "youtube", embed_url: null, youtube_id: "abcdefghijk" });
const captured = cam({
  id: "cap",
  embed_type: "iframe",
  embed_url: "https://tv.streamcasthd.com/live-stream-video-widget/laslenas",
  still_url: "https://x.supabase.co/storage/v1/object/public/cam-stills/cap/20261209-1500.jpg",
  still_captured_at: "2026-12-09T15:00:00Z",
});

test("the map preview says what the picture is: operator stills are \"still\", posters and captures \"preview\"", () => {
  const kinds = Object.fromEntries(
    [image, brownrice, ipcamlive, youtube, captured].map((c) => [c.id, pickPreview([c], 123)?.kind]),
  );
  assert.deepEqual(kinds, { "cam-1": "still", br: "still", ipc: "still", yt: "preview", cap: "preview" });
});

test("no map preview is ever labelled live, whatever the health check said (audit #9)", () => {
  for (const failures of [0, 1, -1]) {
    const all = [image, brownrice, ipcamlive, youtube, captured].map((c) => ({ ...c, consecutive_failures: failures }));
    const candidates = pickPreviewCandidates(all, 123);
    assert.equal(candidates.length, all.length);
    for (const candidate of candidates) {
      assert.ok(candidate.kind === "still" || candidate.kind === "preview", `${candidate.cam.id}: ${candidate.kind}`);
    }
  }
});

test("a direct image feed is cache-busted once; provider snapshots keep their published URL", () => {
  assert.equal(pickPreview([image], 123)?.src, "https://cams.example/summit.jpg?_t=123");
  assert.equal(pickPreview([cam({ embed_url: "https://cams.example/summit.jpg?size=l" })], 123)?.src, "https://cams.example/summit.jpg?size=l&_t=123");
  assert.equal(pickPreview([brownrice], 123)?.src, "https://player.brownrice.com/snapshot/vailch21");
  assert.equal(pickPreview([], 123), null);
});
