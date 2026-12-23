import { test } from "node:test";
import assert from "node:assert/strict";
import { publicHttps } from "../lib/public-https";
import { snapshotRedirect } from "./camera-media";
import { approvedMedia, get, streamFrame } from "./cam-capture-stills";

const snapshot = "https://g1.ipcamlive.com/player/snapshot.php?alias=mill";
const cdn = "https://s33.ipcamlive.com/streams/0123456789abcdefg/snapshot.jpg";

test("only snapshot requests accept one reviewed JPEG hop, without forwarding player headers", async t => {
  const request = t.mock.method(publicHttps, "bytes", async (url: URL, opts: { headers: Record<string, string>; signal: AbortSignal; maxBytes: number }) => {
    if (url.href === snapshot) return { status: 302, location: cdn, data: Buffer.alloc(0) };
    assert.equal(url.href, cdn);
    assert.deepEqual(Object.keys(opts.headers), ["User-Agent"]);
    return { status: 200, type: "image/jpeg", data: Buffer.from("frame") };
  });
  await assert.rejects(get(snapshot), /redirect/);
  assert.equal((await get(snapshot, { redirect: "manual" })).headers.get("location"), cdn);
  const res = await get(snapshot, { redirect: "snapshot", referer: "https://g1.ipcamlive.com/", maxBytes: 8192 });
  assert.equal(await res.text(), "frame");
  assert.equal(request.mock.callCount(), 4);
  const [, first] = request.mock.calls[2].arguments;
  const [, second] = request.mock.calls[3].arguments;
  assert.equal(second.signal, first.signal);
  assert.equal(second.maxBytes, 8192);
  request.mock.mockImplementation(async () => ({ status: 302, location: cdn, data: Buffer.alloc(0) }));
  await assert.rejects(get(snapshot, { redirect: "snapshot" }), /redirect/);
  assert.equal(request.mock.callCount(), 6);
});

test("redirect exceptions require exact host, source path, camera and media type", () => {
  const allows = (a: string, b: string) => snapshotRedirect(new URL(a), new URL(b));
  assert.equal(allows(snapshot, cdn.replace("://", "://user@")), false);
  for (const bad of [cdn + "?token=x", cdn.replace("s33.", "s777."), cdn.replace("snapshot.jpg", "other.jpg"),
    cdn.replace(".com/", ".com.evil.example/"), cdn.replace("https:", "http:"), cdn.replace(".com/", ".com:8443/")]) {
    assert.equal(allows(snapshot, bad), false);
  }
  assert.equal(approvedMedia(new URL(cdn)), false);
  assert.equal(allows(snapshot.replace("snapshot", "player"), cdn), false);
  assert.equal(allows("https://api.wetmet.net/", cdn), false);
  const castle = "https://skicastle.ca/images/7081/video.jpg";
  assert.ok(allows(castle, castle.replace("://", "://www.")));
  assert.equal(allows(castle, "https://www.skicastle.ca/images/7083/video.jpg"), false);
  const webcam = "https://webcam.io/webcams/demo/latest.jpg";
  const asset = "https://assets12.webcam.io/w12/demo/20261222/112233-abc123.jpg";
  assert.ok(allows(webcam, asset));
  assert.equal(allows(webcam, asset.replace("demo", "other")), false);
  const image = "https://skaping.s3.gra.io.cloud.ovh.net/bromont/rm4/2026/12/22/hd/12-00.jpg";
  assert.ok(allows("https://api.skaping.com/media/getLatest", image));
  assert.equal(approvedMedia(new URL(image.replace("bromont", "unreviewed"))), false);
});

test("shared storage remains confined to the reviewed image paths", () => {
  for (const url of [
    "https://storage.googleapis.com/shames_webcam_images/camera2-latest-timestamp.png",
    "https://s3.amazonaws.com/images.repo.mh.wetmet.net/196-01-01/current_thumbnail.jpg",
    "https://eaglecams.ci.juneau.ak.us/eagle-ptarm-top-cam-3.jpeg",
    "https://api.mtbachelor.com/api/v1/cams/mtn/12",
  ]) {
    assert.ok(approvedMedia(new URL(url)));
    assert.equal(approvedMedia(new URL(url + "/other")), false);
    assert.equal(approvedMedia(new URL(url + "?redirect=x")), false);
    assert.equal(approvedMedia(new URL(url.replace("://", "://user@"))), false);
  }
});

test("fragmented MP4 is limited to a matched local Ski Cooper pair and remains bounded", async t => {
  const base = "https://skicooper.com:8443/ridge/";
  const url = base + "video1_stream.m3u8?session=abc";
  const init = "123456abcdef_video1_init.mp4?session=abc";
  const segment = "123456abcdef_video1_seg12345.mp4?session=abc";
  const body = `#EXTM3U\n#EXT-X-MAP:URI="${init}"\n#EXTINF:1\n${segment}`;
  let manifest = body;
  const request = t.mock.method(publicHttps, "bytes", async (target: URL, _opts: { maxBytes: number }) => {
    const data = target.href === base + init ? "0000ftyp" : target.href === base + segment ? "invalid!" : manifest;
    return { status: 200, data: Buffer.from(data) };
  });
  for (const invalid of [body.replace(init, "https://example.com/init.mp4"), body.replace(segment, "../" + segment),
    body.replace(segment, segment.replace("abc", "def")), body.replace("session=abc", "session=xyz"),
    body + "\n#EXT-X-KEY:METHOD=AES-128", body + "\n#EXT-X-BYTERANGE:23", body + '\n#EXT-X-MAP:URI="extra"']) {
    manifest = invalid;
    const before = request.mock.callCount();
    await assert.rejects(streamFrame(url, "/tmp/unused.jpg"), /Unsupported/);
    assert.equal(request.mock.callCount(), before + 1);
  }
  manifest = body;
  await assert.rejects(streamFrame(url.replace("skicooper.com:8443", "api.wetmet.net"), "/tmp/unused.jpg"), /Unsupported/);
  await assert.rejects(streamFrame(url, "/tmp/unused.jpg"), /Expected MP4 fragment/);
  assert.equal(request.mock.calls.at(-1)!.arguments[1].maxBytes, 15 * 1024 * 1024 - 8);
});

test("only Bryce segments request a prefix and oversized replies remain capped", async t => {
  const request = t.mock.method(publicHttps, "bytes", async (_url: URL, options: { headers: Record<string, string>; maxBytes: number }) => {
    assert.ok(options.maxBytes <= 15 * 1024 * 1024);
    return { status: 206, type: "video/MP2T", data: Buffer.alloc(0) };
  });
  const base = "https://stream.resortcams.com/live/bryceresort.stream/";
  for (const path of ["media_123.ts", "chunklist.m3u8", "../other/part.ts"]) await get(base + path);
  assert.deepEqual(request.mock.calls.map(c => c.arguments[1].headers.Range), ["bytes=0-4194303", undefined, undefined]);
});
