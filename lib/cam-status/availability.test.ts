import test from "node:test";
import assert from "node:assert/strict";
import { checkCamera, hasAvailabilityCheck } from "./availability";

const player = "https://g1.ipcamlive.com/player/player.php?alias=Winter7&autoplay=1";
const state = "https://g1.ipcamlive.com/player/getcamerastreamstate.php?alias=Winter7";

test("only probe a supported player on a reviewed origin with one camera alias", async () => {
  for (const host of ["g0.", "g1.", "g3.", "www.", ""]) {
    assert.equal(hasAvailabilityCheck(player.replace("g1.", host)), true);
  }
  assert.equal(hasAvailabilityCheck("https://player.brownrice.com/embed/snow12"), true);
  for (const url of [
    player.replace("https:", "http:"), player.replace("g1.", "unreviewed."),
    player.replace(".com/", ".com.example/"), player.replace(".com/", ".com:444/"),
    player.replace("//g1", "//user@g1"), player.replace("player.php", "snapshot.php"),
    player.replace("Winter7", ""), player.replace("Winter7", "a".repeat(65)),
    player.replace("Winter7", "mountain%2Ftrails"), player + "&alias=Other",
    "https://www.youtube.com/embed/abcdefghijk", "not a player",
  ]) {
    assert.equal(hasAvailabilityCheck(url), false);
    let contacted = false;
    assert.equal(await checkCamera(url, async () => { contacted = true; return new Response(); }), "unknown");
    assert.equal(contacted, false);
  }
});

test("IPCamLive requires an explicit stream state and never forwards other parameters", async () => {
  for (const [flag, expected] of [[1, "available"], ["1", "available"], [0, "unavailable"],
    ["0", "unavailable"], [false, "unknown"], [null, "unknown"], [2, "unknown"]] as const) {
    const result = await checkCamera(player, async (input, init) => {
      assert.equal(String(input), state);
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      return new Response(JSON.stringify({ details: { streamavailable: flag } }), {
        headers: { "content-type": "text/html" },
      });
    });
    assert.equal(result, expected);
  }
});

test("blocked, slow, oversized or malformed provider responses cannot disable playback", async () => {
  for (const handler of [
    async () => new Response("denied", { status: 403 }),
    async () => new Response("<html>player</html>"),
    async () => new Response(" ".repeat(100_000) + '{"details":{"streamavailable":0}}'),
    async () => { throw new Error("network"); },
  ]) assert.equal(await checkCamera(player, handler), "unknown");
});
