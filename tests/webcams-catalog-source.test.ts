import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Metadata } from "next";
import type { ReactElement } from "react";
import type { CamTimelapses } from "../lib/cam-timelapse";
import type { Cam, ResortWithData } from "../lib/types";
import { replaceModule } from "./helpers/load-route";
import { renderWithRouter } from "./helpers/render-with-router";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const reads: {
  resorts: () => Promise<ResortWithData[]>;
  slugs: () => Promise<string[]>;
  allResortsCalls: number;
  bySlugCalls: number;
  slugsCalls: number;
  timelineCamOrder: readonly string[];
  timelapseCamOrder: readonly string[];
  clips: CamTimelapses[];
} = {
  resorts: async () => [],
  slugs: async () => [],
  allResortsCalls: 0,
  bySlugCalls: 0,
  slugsCalls: 0,
  timelineCamOrder: [],
  timelapseCamOrder: [],
  clips: [],
};

replaceModule("./lib/supabase.ts", {
  getAllResorts: () => {
    reads.allResortsCalls += 1;
    return reads.resorts();
  },
  getResortBySlug: () => {
    reads.bySlugCalls += 1;
    throw new Error("getResortBySlug must not be called by /resorts/[slug]/webcams");
  },
  getAllResortSlugs: () => {
    reads.slugsCalls += 1;
    return reads.slugs();
  },
  getResortCamTimelines: async (_resortId: string, camOrder: readonly string[]) => {
    reads.timelineCamOrder = camOrder;
    return new Map();
  },
  getResortTimelapses: async (_resortId: string, camOrder: readonly string[]) => {
    reads.timelapseCamOrder = camOrder;
    return reads.clips;
  },
});

const load = createRequire(join(process.cwd(), "package.json"));
const webcamsPage = load("./app/resorts/[slug]/webcams/page.tsx") as {
  default: (props: { params: Promise<{ slug: string }> }) => Promise<ReactElement>;
  generateMetadata: (props: { params: Promise<{ slug: string }> }) => Promise<Metadata>;
  generateStaticParams: () => Promise<Array<{ slug: string }>>;
  revalidate: number;
  dynamicParams: boolean;
};

function makeCam(id: string, name: string, over: Partial<Cam> = {}): Cam {
  return Object.freeze({
    id,
    resort_id: "r-big-white",
    name,
    elevation: null,
    embed_type: "iframe",
    embed_url: `https://cams.example/${id}`,
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    last_probe_ok: true,
    auto_disabled: false,
    last_checked_at: "2026-12-23T18:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  }) as Cam;
}

function makeResort(over: Partial<ResortWithData> = {}): ResortWithData {
  return Object.freeze({
    id: "r-big-white",
    name: "Big White",
    slug: "big-white",
    state: "BC",
    country: "CA",
    region: "Okanagan",
    lat: 49.72,
    lng: -118.93,
    website_url: "https://www.bigwhite.com",
    cam_page_url: "https://www.bigwhite.com/mountain-info/webcams",
    cond_rating: "good",
    snotel_station_id: null,
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    snow_report: null,
    cams: Object.freeze([]) as unknown as Cam[],
    ...over,
  }) as ResortWithData;
}

function camListOrder(html: string): string[] {
  return [...html.matchAll(/<li id="cam-([^"]+)"/g)].map((m) => m[1]);
}

function summaryText(html: string): string {
  const match = html.match(/data-testid="webcams-summary">([^<]+)</);
  assert.ok(match, "webcams-summary not found");
  return match[1];
}

beforeEach(() => {
  reads.resorts = async () => [];
  reads.slugs = async () => [];
  reads.allResortsCalls = 0;
  reads.bySlugCalls = 0;
  reads.slugsCalls = 0;
  reads.timelineCamOrder = [];
  reads.timelapseCamOrder = [];
  reads.clips = [];
});

test("webcams hide an expired rolling clip from the player and video metadata and keep the dated storm", async () => {
  reads.resorts = async () => [makeResort({ cams: [makeCam("one", "Summit")] })];
  const clip = {
    id: "old", window: "24h", url: "https://example.com/expired.mp4", posterUrl: "https://example.com/expired.jpg",
    startsAt: "2020-12-18T12:00:00Z", endsAt: "2020-12-19T11:00:00Z",
    renderedAt: new Date().toISOString(), stormDate: null, frames: 48, bytes: 12345,
  };
  const storm = { ...clip, id: "storm", window: "storm", stormDate: "2020-12-19", url: "https://example.com/storm.mp4", posterUrl: null };
  reads.clips = [{ camId: "one", current: clip, storms: [storm] }];
  const page = () => webcamsPage.default({ params: Promise.resolve({ slug: "big-white" }) });
  const html = renderWithRouter(await page());
  assert.doesNotMatch(html, /expired\.(jpg|mp4)|id="timelapse-heading"/);
  assert.match(html, /aria-labelledby="storm-reel-heading"/);
  assert.match(html, /storm\.mp4/);
  assert.equal((html.match(/data-testid="timelapse-play"/g) ?? []).length, 1);

  reads.clips = [{ camId: "one", current: clip, storms: [] }];
  assert.doesNotMatch(renderWithRouter(await page()), /timelapse-strip|expired\.mp4/);
  reads.clips = [{ camId: "one", current: { ...clip, startsAt: null, endsAt: clip.renderedAt, url: "https://example.com/recent.mp4", posterUrl: null }, storms: [] }];
  assert.match(renderWithRouter(await page()), /recent\.mp4/);
});

test("metadata and HTML read the tagged catalog, sort active cams deterministically without mutation, and do not leak other resorts", async () => {
  const cams = Object.freeze([
    makeCam("cam-z", "Summit"),
    makeCam("cam-inactive", "AAA Inactive", { is_active: false }),
    makeCam("cam-beta", "beta"),
    makeCam("cam-disabled", "AAB Disabled", { auto_disabled: true }),
    makeCam("cam-a", "Summit", { consecutive_failures: 1, last_probe_ok: false }),
    makeCam("cam-alpha", "Alpha"),
  ]) as unknown as Cam[];
  const originalIds = cams.map((c) => c.id);

  const bigWhite = makeResort({ cams });
  const otherResort = makeResort({
    id: "r-other",
    name: "Secret Other Mountain",
    slug: "secret-other-mountain",
    cams: Object.freeze([makeCam("cam-other", "Other Cam", { resort_id: "r-other" })]) as unknown as Cam[],
  });
  const catalog = Object.freeze([otherResort, bigWhite]) as unknown as ResortWithData[];
  reads.resorts = async () => catalog as ResortWithData[];

  const params = Promise.resolve({ slug: "big-white" });
  const meta = await webcamsPage.generateMetadata({ params });
  const html = renderWithRouter(await webcamsPage.default({ params }));

  assert.equal(reads.bySlugCalls, 0);
  assert.ok(reads.allResortsCalls >= 1);
  assert.deepEqual(meta.title, { absolute: "Big White Live Webcams — 4 Cams | PeakCam" });
  assert.equal(
    meta.description,
    "Every webcam at Big White (4), click to play, with each cam's last health check and PeakCam's archived frames from the last 24 hours where the operator allows.",
  );
  assert.equal(meta.alternates?.canonical, "https://www.peakcam.io/resorts/big-white/webcams");
  assert.equal(meta.alternates?.types?.["text/markdown"], "https://www.peakcam.io/resorts/big-white/webcams/index.md");
  // A failed Summit remains retryable after the healthy Summit, regardless of ID.
  const expected = ["cam-alpha", "cam-beta", "cam-z", "cam-a"];
  assert.deepEqual(camListOrder(html), expected);
  assert.deepEqual(reads.timelineCamOrder, expected);
  assert.deepEqual(reads.timelapseCamOrder, expected);
  assert.deepEqual(cams.map((c) => c.id), originalIds);
  assert.equal(summaryText(html), "4 webcams at Big White. 3 passed their last check and 1 failed. Latest check was 11:00 a.m. MT Dec 23.");
  assert.doesNotMatch(html, /Secret Other Mountain|secret-other-mountain|cam-other/);
});

test("camera priority is stable on overview and deterministic for the directory", async () => {
  const { orderedActiveCams } = await import("../lib/cam-health");
  const cams = Object.freeze([
    makeCam("link", "A", { embed_type: "link" }),
    makeCam("failed", "B", { last_probe_ok: false, consecutive_failures: 0 }),
    makeCam("z", "Summit"),
    makeCam("a", "Summit"),
    makeCam("untested", "C", { last_checked_at: null, last_probe_ok: null }),
    makeCam("disabled", "D", { auto_disabled: true }),
    makeCam("hidden", "E", { is_active: false }),
  ]);
  assert.deepEqual(orderedActiveCams(cams).map(c => c.id), ["z", "a", "untested", "failed", "link"]);
  assert.deepEqual(orderedActiveCams(cams, "name").map(c => c.id), ["a", "z", "untested", "failed", "link"]);
});

test("missing or inactive slug resolves to absent metadata and notFound, while catalog errors propagate", async () => {
  reads.resorts = async () => [makeResort({ slug: "inactive-resort", is_active: false })];

  assert.deepEqual(await webcamsPage.generateMetadata({ params: Promise.resolve({ slug: "no-such-slug" }) }), {});
  await assert.rejects(
    () => webcamsPage.default({ params: Promise.resolve({ slug: "no-such-slug" }) }),
    (err: { digest?: string }) => typeof err?.digest === "string" && err.digest.includes("404"),
  );
  assert.deepEqual(await webcamsPage.generateMetadata({ params: Promise.resolve({ slug: "inactive-resort" }) }), {});
  await assert.rejects(
    () => webcamsPage.default({ params: Promise.resolve({ slug: "inactive-resort" }) }),
    (err: { digest?: string }) => typeof err?.digest === "string" && err.digest.includes("404"),
  );

  const outage = new Error("catalog unavailable");
  reads.resorts = async () => {
    throw outage;
  };
  await assert.rejects(() => webcamsPage.generateMetadata({ params: Promise.resolve({ slug: "big-white" }) }), (err) => err === outage);
  await assert.rejects(() => webcamsPage.default({ params: Promise.resolve({ slug: "big-white" }) }), (err) => err === outage);
});

test("preserves ISR exports and generateStaticParams via getAllResortSlugs", async () => {
  reads.slugs = async () => ["big-white", "alta"];
  assert.equal(webcamsPage.revalidate, 3600);
  assert.equal(webcamsPage.dynamicParams, false);
  assert.deepEqual(await webcamsPage.generateStaticParams(), [{ slug: "big-white" }, { slug: "alta" }]);
  assert.equal(reads.slugsCalls, 1);
  assert.equal(reads.allResortsCalls, 0);
});
