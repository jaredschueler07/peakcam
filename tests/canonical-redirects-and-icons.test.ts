import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "csv-parse/sync";
import nextConfig from "../next.config";
import { RESORT_TABS } from "@/lib/resort-pages";

const ROOT = resolve(__dirname, "..");
const ALIASES = [
  ["mammoth-mountain", "mammoth"],
  ["mt-rose-ski-tahoe", "mt-rose"],
  ["summit-at-snoqualmie", "snoqualmie"],
] as const;

test("confirmed alias destinations are active CSV slugs and aliases are absent", () => {
  const rows = parse(readFileSync(resolve(ROOT, "data/resorts.csv"), "utf8"), { columns: true, skip_empty_lines: true }) as { slug: string; is_active: string }[];
  for (const [alias, canonical] of ALIASES) {
    const matches = rows.filter((r) => r.slug === canonical);
    assert.equal(matches.length, 1, `expected one row for ${canonical}`);
    assert.equal(matches[0].is_active, "true", `${canonical} must be active`);
    assert.equal(rows.some((r) => r.slug === alias), false, `${alias} must not exist in CSV`);
  }
});

test("next.config.ts defines exact permanent alias redirects and leaves other paths alone", async () => {
  assert.ok(nextConfig.redirects);
  assert.notEqual(nextConfig.trailingSlash, true);
  const redirects = await nextConfig.redirects();
  assert.equal(new Set(redirects.map((r) => r.source)).size, redirects.length, "redirect sources must be unique");

  const unconditional = redirects.filter((r) => !r.has && !r.missing);
  assert.deepEqual(unconditional.filter((r) => /[:*+?()[\]{}\\]/.test(r.source)), [], "expected static paths");
  const unconditionalSources = new Set(unconditional.map((r) => r.source));

  for (const [alias, canonical] of ALIASES) {
    for (const { segment } of RESORT_TABS) {
      const suffix = segment ? `/${segment}` : "";
      const expected = { source: `/resorts/${alias}${suffix}`, destination: `/resorts/${canonical}${suffix}`, permanent: true };
      assert.deepEqual(redirects.find((r) => r.source === expected.source), expected);
      assert.equal(unconditionalSources.has(expected.destination), false, `${expected.destination} must not chain`);
    }
  }

  assert.deepEqual(redirects.find((r) => r.source === "/connect"), { source: "/connect", destination: "/", permanent: true });
  assert.deepEqual(redirects.find((r) => r.source === "/:path*"), {
    source: "/:path*", has: [{ type: "host", value: "peakcam.vercel.app" }], destination: "https://www.peakcam.io/:path*", permanent: true,
  });

  const unchanged = [
    "/", "/ski-cams", "/snow-report", "/resorts/alta",
    "/resorts/mammoth", "/resorts/mammoth/snow-report", "/resorts/mt-rose", "/resorts/snoqualmie",
    "/resorts/mammoth-mountain-2", "/resorts/mt-rose-ski-tahoe-extra", "/resorts/summit-at-snoqualmie-west",
    "/resorts/mammoth-mountain/drop-in", "/resorts/mt-rose-ski-tahoe/drop-in", "/resorts/summit-at-snoqualmie/drop-in",
    "/resorts/mammoth-mountain/index.md", "/resorts/mammoth-mountain/powder.xml", "/resorts/mammoth-mountain/unknown",
    "/api/mcp", "/api/v1/resorts/mammoth", "/apple-icon.png", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png",
  ];
  for (const path of unchanged) assert.equal(unconditionalSources.has(path), false, `${path} must not redirect`);
});

test("public apple-touch icons equal app/apple-icon.png", () => {
  const source = readFileSync(resolve(ROOT, "app/apple-icon.png"));
  for (const name of ["apple-touch-icon.png", "apple-touch-icon-precomposed.png"]) {
    assert.ok(readFileSync(resolve(ROOT, "public", name)).equals(source), `public/${name} must match app/apple-icon.png`);
  }
});
