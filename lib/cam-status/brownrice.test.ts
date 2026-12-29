import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBrownrice, streamURL } from "./brownrice";

const name = "summit_7";
const embed = "https://player.brownrice.com/embed/" + name;
const config = "https://live4.brownrice.com/?sn=" + name;
const path = "/summit_7/summit_7.stream/main_playlist.m3u8";
const origin = "https://streamer8.brownrice.com";
const playlist = origin + path;
const script = (url: string) => '  camera_a1b2c3d4e5f6a1b2c3d4["playlistUrl"] = "' + url + '";\n';

test("reads current per-player playlist fields and legacy Brownrice configurations", () => {
  for (const host of [origin, "https://live5.brownrice.com:444"]) {
    assert.equal(streamURL(script(host + path), name), host + path);
  }
  assert.equal(streamURL('camera["name"]="summit_7";camera["streamurl"]="https://live2.brownrice.com/";', name),
    "https://live2.brownrice.com" + path);
});

test("accepts only published provider paths tied to the exact requested camera", () => {
  for (const href of [origin + "/other/other.stream/main_playlist.m3u8", origin + "/a/.." + path,
    origin + ".example.org" + path, origin + ":444" + path, origin + ":8443" + path,
    playlist + "?next=ignored", playlist + "#test", playlist.replace("https:", "http:"),
    playlist.replace("streamer8", "u:p@streamer8"), playlist.replace("streamer8", "streamer"),
    playlist.replace("main_playlist.m3u8", "directory/playlist.m3u8")]) {
    assert.equal(streamURL(script(href), name), null);
  }
  assert.equal(streamURL(script(playlist), "another"), null);
  assert.equal(streamURL(script(playlist).replace("playlistUrl", "adUrl"), name), null);
});

test("checks playlist availability without following arbitrary media or redirect targets", async () => {
  for (const [next, status, expected] of [
    ["main.m3u8", 200, "available"], ["main.m3u8", 404, "unavailable"],
    ["https://other.invalid/main.m3u8", 200, "unknown"], ["../other.m3u8", 200, "unknown"],
  ] as const) {
    const requests: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push(url);
      assert.equal(init?.redirect, "error");
      if (url === embed) return new Response('<script src="' + config + '"></script>');
      if (url === config) return new Response(script(playlist));
      if (url === playlist) return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n" + next);
      if (url === new URL("main.m3u8", playlist).href) {
        return new Response("#EXTM3U\n#EXTINF:4,\npart.ts", { status });
      }
      throw new Error("Unexpected URL");
    };
    assert.equal(await checkBrownrice(embed, fetcher), expected);
    assert.deepEqual(requests, [embed, config, playlist, ...(expected === "unknown" ? [] : [new URL(next, playlist).href])]);
  }
});

test("keeps published playlists on the same player and rejects ambiguous metadata", () => {
  const scoped = "camera_a1b2c3d4e5f6a1b2c3d4";
  const field = (key: string, value: string) => scoped + '["' + key + '"]="' + value + '";\n';
  const published = script(playlist);
  const meta = field("name", name) + field("streamurl", origin) + field("typeid", "6");
  assert.equal(streamURL(meta + published, name), playlist);
  for (const source of [
    published + published, field("name", "other") + published,
    meta + published.replace(scoped, scoped.replace("a1b2", "bbbb")),
    meta + script("https://other.example" + path),
    meta + published.replace(name + "/", "another/"),
    field("streamurl", "https://other.example") + published,
    meta + script(origin + ":444" + path),
  ]) assert.equal(streamURL(source, name), null);
});
