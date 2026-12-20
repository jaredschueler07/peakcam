import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RUN_WATCHDOG_MS,
  activeChildren,
  ffmpegFrameArgs,
  formatWatchdogMessage,
  frameStats,
  isBlankFrame,
  killActiveChildren,
  m3u8In,
  ogImage,
} from "./cam-capture-stills";

const fill = (v: number) => new Uint8Array(32 * 18).fill(v);

test("uniform grey, white and black frames are blank", () => {
  assert.equal(isBlankFrame(frameStats(fill(128))), true);
  assert.equal(isBlankFrame(frameStats(fill(250))), true);
  assert.equal(isBlankFrame(frameStats(fill(3))), true);
});

test("a dark night frame with a few bright pixels is still blank", () => {
  const g = fill(2); g[0] = 200; g[1] = 180;
  assert.equal(isBlankFrame(frameStats(g)), true);
});

test("fog (bright, low contrast) and ordinary scenes pass", () => {
  // Real fog frame from Sunlight Mountain measured mean ~205, spread ~7: bright with faint tree outlines.
  const fog = fill(205); for (let i = 0; i < fog.length; i += 3) fog[i] = 190;
  const stats = frameStats(fog);
  assert.ok(stats.spread >= 3 && stats.mean > 10, `fog spread ${stats.spread}`);
  assert.equal(isBlankFrame(stats), false);
  const scene = new Uint8Array(32 * 18).map((_, i) => (i % 32) * 8);
  assert.equal(isBlankFrame(frameStats(scene)), false);
});

test("ffmpegFrameArgs accepts only a local file and forces a demuxer", () => {
  assert.throws(() => ffmpegFrameArgs("https://example.org/live.m3u8", "/tmp/out.jpg", "mpegts"));
  const args = ffmpegFrameArgs("/tmp/input", "/tmp/out.jpg", "jpeg_pipe");
  assert.equal(args[args.indexOf("-f") + 1], "jpeg_pipe");
});

test("m3u8In and ogImage extract stream and poster URLs from player HTML", () => {
  const escaped = `<script>var src = "https:\\/\\/cdn.example.com\\u002flive\\u002findex.m3u8?token=abc";</script>`;
  assert.equal(m3u8In(escaped), "https://cdn.example.com/live/index.m3u8?token=abc");
  assert.equal(m3u8In("<html>no stream here</html>"), null);

  assert.equal(
    ogImage(`<meta property="og:image" content="https://example.com/poster.jpg">`),
    "https://example.com/poster.jpg",
  );
  assert.equal(
    ogImage(`<meta content="https://example.com/tw.jpg" name="twitter:image">`),
    "https://example.com/tw.jpg",
  );
});

test("formatWatchdogMessage names the deadline and any cams still in flight", () => {
  assert.equal(RUN_WATCHDOG_MS, 30 * 60_000);
  assert.equal(
    formatWatchdogMessage(new Set(["skicooper/Top", "alta/High Rustler"])),
    "[cam-stills] watchdog: run exceeded 30 min, exiting (in flight: skicooper/Top, alta/High Rustler)",
  );
  assert.equal(
    formatWatchdogMessage(new Set()),
    "[cam-stills] watchdog: run exceeded 30 min, exiting (no cams in flight)",
  );
});

test("killActiveChildren sends SIGKILL to tracked ffmpeg/ffprobe children", () => {
  assert.ok(activeChildren instanceof Set);
  const signals: string[] = [];
  const fakeChild = {
    kill: (sig: string) => {
      signals.push(sig);
      return true;
    },
  };
  const throwingChild = {
    kill: () => {
      throw new Error("ESRCH");
    },
  };
  const count = killActiveChildren([fakeChild as never, throwingChild as never]);
  assert.equal(count, 1);
  assert.deepEqual(signals, ["SIGKILL"]);
});
