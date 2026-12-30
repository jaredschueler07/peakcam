import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { beechSource, parseBeechContent } from "./beech";

const TPL_LINE = "q 0 J 1 w 0 j 0 G 0 g 1.0000 0 0 1.0000 0.0000 0.0000 cm /TPL0 Do Q";

function toUtf16BeAscii(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    out += `\x00${text[i]}`;
  }
  return out;
}

function textLine(coord: string, rawLiteral: string, gap = "  ", color = "0.000 g", tr = "0 Tr", op = "Tj"): string {
  return `q ${color}${gap}${tr} BT ${coord} Td${gap}(${rawLiteral}) ${op} ET Q`;
}

function syntheticContent(
  dateRaw = toUtf16BeAscii("Dec 29, 2026 6:25am"),
  depthRaw = toUtf16BeAscii('44"-58"'),
  opts: { tpl?: string; extra?: string[]; order?: "date-first" | "depth-first" | "date-before-tpl" | "depth-before-tpl"; gap?: string; color?: string; tr?: string; op?: string; dateCoord?: string; depthCoord?: string } = {},
): string {
  const tpl = opts.tpl ?? TPL_LINE;
  const date = textLine(opts.dateCoord ?? "229.183 685.554", dateRaw, opts.gap, opts.color, opts.tr, opts.op);
  const depth = textLine(opts.depthCoord ?? "113.103 436.322", depthRaw, opts.gap, opts.color, opts.tr, opts.op);
  const lines = opts.extra ?? ["BT /F1 12.000 Tf ET", "q 0.000 g  0 Tr BT 50.000 200.000 Td  (\x002\x000\x002\x000\x00-\x000\x001\x00-\x000\x001) Tj ET Q"];
  if (opts.order === "depth-first") return [tpl, ...lines, depth, date].join("\n");
  if (opts.order === "date-before-tpl") return [date, tpl, depth].join("\n");
  if (opts.order === "depth-before-tpl") return [depth, tpl, date].join("\n");
  return [tpl, ...lines, date, depth].join("\n");
}

function buildSyntheticPdf(opts: {
  header?: string;
  pageDict?: string;
  streamFilter?: string;
  streamBytes?: Buffer;
  streamLengthOverride?: number;
  pagesDict?: string;
  resourcesDict?: string;
  tpl21?: string;
  tpl22?: string;
  catalogDict?: string;
  infoDict?: string;
  trailerExtra?: string;
  eofSuffix?: string;
  extraBeforeXref?: string;
} = {}): string {
  const content = opts.streamBytes ?? deflateSync(Buffer.from(syntheticContent(), "latin1"));
  const length = opts.streamLengthOverride ?? content.length;
  const header = opts.header ?? "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const pageDict =
    opts.pageDict ??
    "<</Type /Page\n/Parent 1 0 R\n/MediaBox [0 0 595.280 841.890]\n/TrimBox [0.000 0.000 595.280 841.890]\n/Resources 2 0 R\n/Group << /Type /Group /S /Transparency /CS /DeviceRGB >> \n/Contents 4 0 R>>";
  const filter = opts.streamFilter ?? "/FlateDecode";
  const pagesDict =
    opts.pagesDict ??
    "<</Type /Pages\n/Kids [3 0 R ]\n/Count 1\n/MediaBox [0 0 595.280 841.890]\n>>";
  const resourcesDict = opts.resourcesDict ?? "<<\n/ProcSet [/PDF /Text]\n/XObject <<\n/TPL0 21 0 R\n>>\n>>";
  const tpl21 =
    opts.tpl21 ??
    "21 0 obj\n<</Type /XObject /Subtype /Form /Length 3>>\nstream\nabc\nendstream\nendobj\n";
  const tpl22 =
    opts.tpl22 ??
    "22 0 obj\n<</Type /XObject /Subtype /Form /Length 3>>\nstream\ndef\nendstream\nendobj\n";
  const catalogDict = opts.catalogDict ?? "<</Type /Catalog /Pages 1 0 R>>";
  const infoDict =
    opts.infoDict ??
    '<</Title (Average base 99"-99") /CreationDate (D:20200101000000-05\'00\') /ModDate (D:20200101000000-05\'00\')>>';

  let out = "";
  out += header;
  out += `3 0 obj\n${pageDict}\nendobj\n`;
  out += `4 0 obj\n<<${filter ? `/Filter ${filter} ` : ""}/Length ${length}>>\nstream\n`;
  out += content.toString("latin1");
  out += "\nendstream\nendobj\n";
  out += `1 0 obj\n${pagesDict}\nendobj\n`;
  out += `2 0 obj\n${resourcesDict}\nendobj\n`;
  out += tpl21;
  out += tpl22;
  out += `5 0 obj\n${catalogDict}\nendobj\n`;
  out += `6 0 obj\n${infoDict}\nendobj\n`;
  out += opts.extraBeforeXref ?? "";
  const xrefPos = out.length;
  out += "xref\n0 7\n0000000000 65535 f \n";
  out += `trailer\n<<\n/Size 7\n/Root 5 0 R\n/Info 6 0 R\n${opts.trailerExtra ?? ""}>>\n`;
  out += opts.eofSuffix ?? `startxref\n${xrefPos}\n%%EOF\n`;
  return out;
}

test("beechSource exposes pinned metadata", () => {
  assert.equal(beechSource.slug, "beech-mountain");
  assert.equal(beechSource.url, "https://www.beechmountainresort.com/mountain/winter-trail-map/");
  assert.equal(beechSource.feedUrl, "https://www.beechmountainresort.com/mpdf/conditions.php");
  assert.equal(beechSource.format, "pdf");
  assert.equal(typeof beechSource.parse, "function");
});

test("parseBeechContent parses verified synthetic operator layout", () => {
  assert.deepEqual(parseBeechContent(syntheticContent()), {
    minIn: 44,
    maxIn: 58,
    observedAt: "2026-12-29T11:25:00.000Z",
    label: "Average base",
  });
  assert.deepEqual(
    parseBeechContent(syntheticContent(toUtf16BeAscii("Jul 4, 2026 8:15am"), toUtf16BeAscii("12-24 in"), { gap: " ", order: "depth-first" })),
    {
      minIn: 12,
      maxIn: 24,
      observedAt: "2026-07-04T12:15:00.000Z",
      label: "Average base",
    },
  );
  assert.deepEqual(
    parseBeechContent(syntheticContent(toUtf16BeAscii("Dec 29, 2026 12:00am"), toUtf16BeAscii('1"-1"'))),
    {
      minIn: 1,
      maxIn: 1,
      observedAt: "2026-12-29T05:00:00.000Z",
      label: "Average base",
    },
  );
  assert.deepEqual(
    parseBeechContent(syntheticContent(toUtf16BeAscii("Dec 29, 2026 12:00pm"), toUtf16BeAscii('600"-600"'))),
    {
      minIn: 600,
      maxIn: 600,
      observedAt: "2026-12-29T17:00:00.000Z",
      label: "Average base",
    },
  );
});

test("parseBeechContent accepts explicit inch unit variants", () => {
  for (const depth of ['44-58"', "44-58 in", "44-58 in.", "44 in - 58 in", "44-58 inches", '44" - 58"', '44"-44"']) {
    const parsed = parseBeechContent(syntheticContent(undefined, toUtf16BeAscii(depth)));
    assert.ok(parsed, `expected valid depth for ${depth}`);
    assert.equal(parsed.label, "Average base");
    assert.equal(parsed.observedAt, "2026-12-29T11:25:00.000Z");
  }
});

test("parseBeechContent rejects missing, duplicate, reordered, or altered template/operators", () => {
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { tpl: "" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { tpl: `${TPL_LINE}\n${TPL_LINE}` })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { extra: ["/TPL1 Do"] })), null);
  assert.equal(
    parseBeechContent(syntheticContent(undefined, undefined, { tpl: "q 0 J 1 w 0 j 0 G 0 g 1.0000 0 0 1.0000 1.0000 0.0000 cm /TPL0 Do Q" })),
    null,
  );
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { order: "date-before-tpl" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { order: "depth-before-tpl" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { dateCoord: "229.184 685.554" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { depthCoord: "113.103 436.323" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { extra: ["% 229.183 685.554"] })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { extra: ["% 113.103 436.322"] })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { tr: "3 Tr" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { color: "1.000 g" })), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, undefined, { op: "TJ" })), null);
  assert.equal(parseBeechContent(syntheticContent().replace(/\n/g, "\r\n")), null);
});

test("parseBeechContent enforces UTF-16BE ASCII, bounds, explicit inch units, and strict dates", () => {
  assert.equal(parseBeechContent(""), null);
  assert.equal(parseBeechContent("a".repeat(64 * 1024 + 1)), null);
  assert.equal(parseBeechContent(`${syntheticContent()}\u201d`), null);
  assert.equal(parseBeechContent(syntheticContent("Dec 29, 2026 6:25am")), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, '44"-58"')), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, `${toUtf16BeAscii('44"-58"')}\x00`)), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, "\x004\x004\x20\x33\x00-\x005\x008\x20\x33")), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, "\x004\x004\x00\xa0")), null);
  assert.equal(parseBeechContent(syntheticContent(undefined, toUtf16BeAscii('44\\"-58"'))), null);
  assert.equal(parseBeechContent(syntheticContent(toUtf16BeAscii(""))), null);

  for (const badDepth of ["44-58", '44"-58', '44"-58 in', "44-58 ft", "44-58 cm", '58"-44"', '0"-12"', '44"-601"', '44.5"-58"', '44"']) {
    assert.equal(parseBeechContent(syntheticContent(undefined, toUtf16BeAscii(badDepth))), null, `expected reject for ${badDepth}`);
  }
  for (const badDate of ["Feb 30, 2026 6:25am", "Nov 1, 2026 1:30am", "Mar 8, 2026 2:30am", "Dec 29, 2026 6:25am PST", ""]) {
    assert.equal(parseBeechContent(syntheticContent(toUtf16BeAscii(badDate))), null, `expected reject for ${badDate}`);
  }
});

test("beechSource.parse fails closed on unpinned templates, metadata, fetchedAt, and malformed envelopes", () => {
  const fetchedAt = new Date("2026-12-29T12:00:00.000Z");
  // Valid envelope + content + /Info metadata + fetchedAt, but unpinned objects 21 & 22.
  assert.equal(beechSource.parse(buildSyntheticPdf(), fetchedAt), null);

  assert.equal(beechSource.parse("", fetchedAt), null);
  assert.equal(beechSource.parse(`${buildSyntheticPdf()}\u201d`, fetchedAt), null);
  assert.equal(beechSource.parse("x".repeat(1024 * 1024 + 1), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ header: "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ header: "%PDF-1.4\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ eofSuffix: "startxref\n10\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ eofSuffix: "startxref\n10\n%%EOF\ntrailing" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ eofSuffix: "startxref\n1\n%%EOF\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ trailerExtra: "/Prev 12\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ extraBeforeXref: "startxref\n1\n%%EOF\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ pagesDict: "<</Type /Pages\n/Kids [3 0 R ]\n/Count 2\n/MediaBox [0 0 595.280 841.890]\n>>" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ extraBeforeXref: "7 0 obj\n<</Type /Page /Parent 1 0 R>>\nendobj\n" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ pageDict: "<</Type /Page\n/Parent 1 0 R\n/MediaBox [0 0 595.280 841.890]\n/TrimBox [0.000 0.000 595.280 841.890]\n/Resources 2 0 R\n/Group << /Type /Group /S /Transparency /CS /DeviceRGB >> \n/Contents 5 0 R>>" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ streamFilter: "" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ streamLengthOverride: 10 }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ streamBytes: Buffer.from("not-zlib", "latin1") }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ streamBytes: deflateSync(Buffer.alloc(64 * 1024 + 1, 0x20)) }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ resourcesDict: "<<\n/ProcSet [/PDF /Text]\n>>" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ resourcesDict: "<<\n/XObject << /TPL0 22 0 R >>\n>>" }), fetchedAt), null);
  assert.equal(beechSource.parse(buildSyntheticPdf({ resourcesDict: "<<\n/XObject << /TPL0 21 0 R /TPL1 22 0 R >>\n>>" }), fetchedAt), null);
  assert.equal(
    beechSource.parse(
      buildSyntheticPdf({
        extraBeforeXref: "21 0 obj\n<</Type /XObject /Subtype /Form /Length 1>>\nstream\nx\nendstream\nendobj\n",
      }),
      fetchedAt,
    ),
    null,
  );
  assert.equal(
    beechSource.parse(
      buildSyntheticPdf({
        extraBeforeXref: "22 0 obj\n<</Type /XObject /Subtype /Form /Length 1>>\nstream\nx\nendstream\nendobj\n",
      }),
      fetchedAt,
    ),
    null,
  );
});
