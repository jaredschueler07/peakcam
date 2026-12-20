import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mediaCommand } from "./media-sandbox";
import { publicHttps } from "../lib/public-https";
import { get, streamFrame } from "./cam-capture-stills";

test("media sandbox requires immutable local image and a local input", () => {
  assert.throws(() => mediaCommand("ffmpeg", ["-version"], "latest"), /digest/);
  const image = "peakcam/media@sha256:" + "a".repeat(64);
  assert.throws(() => mediaCommand("ffmpeg", ["-i", "https://example.org/live", "-"], image));
  if (!process.getuid?.()) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "media-check-"));
  try {
    const raw = path.join(dir, "image");
    fs.writeFileSync(raw, "fixture");
    const cmd = mediaCommand("ffmpeg", ["-i", raw, path.join(dir, "out.jpg")], image);
    for (const flag of ["--network=none", "--cap-drop=ALL", "--pull=never", "--memory=512m", "--read-only", "-protocol_whitelist"]) {
      assert.ok(cmd.args.includes(flag));
    }
    assert.ok(cmd.args.some(arg => arg.endsWith("/source,readonly")));
    assert.deepEqual(Object.keys(cmd.env).sort(), ["HOME", "NODE_ENV", "PATH"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("camera pages, posters and HLS children use bounded HTTPS without redirects", async t => {
  const request = t.mock.method(publicHttps, "bytes", async (url: URL, opts: { maxBytes: number }) => {
    assert.ok(opts.maxBytes <= 15 * 1024 * 1024);
    if (url.pathname === "/other") return { status: 200, data: Buffer.from("#EXTM3U\n#EXTINF:1\nhttps://example.org/segment.ts") };
    if (url.pathname === "/index") return { status: 200, data: Buffer.from("#EXTM3U\n#EXTINF:1\nsegment.ts") };
    return { status: 302, location: "https://example.com/other", data: Buffer.alloc(0) };
  });
  await assert.rejects(get("https://example.org:3999/"), /port/);
  await assert.rejects(streamFrame("https://api.wetmet.net/index", "/tmp/unwritten.jpg"), /redirect/);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(request.mock.calls[1].arguments[0].pathname, "/segment.ts");
  await assert.rejects(streamFrame("https://api.wetmet.net/other", "/tmp/unwritten.jpg"), /Unapproved/);
  await assert.rejects(get("https://storage.googleapis.com/unrelated/snapshot.jpg"), /Unapproved/);
  assert.equal(request.mock.callCount(), 3);
});

test("offline isolated image converts and probes a repository fixture", { skip: !process.env.PEAKCAM_MEDIA_IMAGE }, async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { ffmpegFrameArgs } = await import("./cam-capture-stills");
  const run = async (tool: string, args: string[]) => {
    const cmd = mediaCommand(tool, args);
    return promisify(execFile)("docker", cmd.args, { env: cmd.env, timeout: 60_000 });
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "media-check-"));
  try {
    const raw = path.join(dir, "raw");
    const out = path.join(dir, "out.jpg");
    fs.copyFileSync("public/images/cam-placeholder.jpg", raw);
    await run("ffmpeg", ffmpegFrameArgs(raw, out, "jpeg_pipe"));
    assert.ok(fs.statSync(out).size);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", out]);
    assert.match(stdout, /^\d+,\d+/);
    const { clipFfmpegArgs, frameFileName } = await import("../lib/cam-timelapse");
    const frameDir = path.join(dir, "frames");
    const video = path.join(dir, "clip.mp4");
    fs.mkdirSync(frameDir);
    for (let i = 0; i < 3; i++) fs.copyFileSync(out, path.join(frameDir, frameFileName(i)));
    await run("ffmpeg", clipFfmpegArgs({ frameDir, out: video }));
    assert.ok(fs.statSync(video).size);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
