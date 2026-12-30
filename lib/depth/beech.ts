import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { localReportTime, parseRange } from "./parse";
import { only } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_PDF_BYTES = 1024 * 1024;
const MAX_CONTENT_BYTES = 64 * 1024;
const REPORT_ZONE = "America/New_York";

// Only the reviewed one-page mPDF layout from Beech Mountain is supported.
// Read its single page stream without interpreting fonts, links or actions.
const PAGE_HEADER = [
  "%PDF-1.4", "%\xe2\xe3\xcf\xd3", "3 0 obj", "<</Type /Page", "/Parent 1 0 R",
  "/MediaBox [0 0 595.280 841.890]", "/TrimBox [0.000 0.000 595.280 841.890]",
  "/Resources 2 0 R", "/Group << /Type /Group /S /Transparency /CS /DeviceRGB >> ",
  "/Contents 4 0 R>>", "endobj", "4 0 obj", "<</Filter /FlateDecode /Length ",
].join("\n");

// Pinned SHA-256 of raw Latin-1 bytes for objects 21 and 22 from "<num> 0 obj\n"
// through "\nendstream\n" (excluding the trailing "endobj").
const STATIC_TEMPLATES = [
  {
    num: 21,
    length: 1026,
    sha256: "89cdf1b7703ef1571248e013fb00662a9d72e366de23ee299934471a8b7b8c26",
  },
  {
    num: 22,
    length: 46407,
    sha256: "00aff0b95ba6848b886dc10ad943aba6f072e1c680f924221d4dc5c6d39cc4ae",
  },
] as const;

const TPL_LINE = "q 0 J 1 w 0 j 0 G 0 g 1.0000 0 0 1.0000 0.0000 0.0000 cm /TPL0 Do Q";
const DATE_COORD = "229.183 685.554";
const DEPTH_COORD = "113.103 436.322";
const DATE_LINE_RE = /^q 0\.000 g +0 Tr BT 229\.183 685\.554 Td +\(([^()]*)\) Tj ET Q$/;
const DEPTH_LINE_RE = /^q 0\.000 g +0 Tr BT 113\.103 436\.322 Td +\(([^()]*)\) Tj ET Q$/;
const EXPLICIT_INCH_END_RE = /(?:inches|inch|in\.?|")$/i;

function field(raw: string): string | null {
  // Each required field is UTF-16BE, limited to printable ASCII here.
  return /^(?:\x00[ -~]){1,64}$/.test(raw) ? raw.replaceAll("\x00", "") : null;
}

export function parseBeechContent(content: string): ParsedDepth | null {
  if (!content || content.length > MAX_CONTENT_BYTES || /[^\x00-\xff]|\r/.test(content)) return null;
  const lines = content.split("\n");
  const template = lines.indexOf(TPL_LINE);
  if (template < 0 || !only(content, /\/TPL/g)) return null;
  const dateLine = lines.findIndex(line => line.includes(DATE_COORD));
  const depthLine = lines.findIndex(line => line.includes(DEPTH_COORD));
  if (dateLine <= template || depthLine <= template ||
      content.indexOf(DATE_COORD) !== content.lastIndexOf(DATE_COORD) ||
      content.indexOf(DEPTH_COORD) !== content.lastIndexOf(DEPTH_COORD)) return null;
  const date = field(DATE_LINE_RE.exec(lines[dateLine])?.[1] ?? "");
  const base = field(DEPTH_LINE_RE.exec(lines[depthLine])?.[1] ?? "");
  if (!date || !base || !EXPLICIT_INCH_END_RE.test(base)) return null;
  const observedAt = localReportTime(date, REPORT_ZONE);
  const range = parseRange(base);
  if (!observedAt || !range || range.maxIn > 600) return null;
  return { ...range, observedAt, label: "Average base" };
}

// The labels are printed on two fixed background forms. A template change
// invalidates the field positions and must be reviewed before use.
function matchesForm(pdf: string, form: typeof STATIC_TEMPLATES[number]): boolean {
  const marker = "\n" + form.num + " 0 obj\n";
  const start = pdf.indexOf(marker) + 1;
  if (start === 0 || pdf.lastIndexOf(marker) !== start - 1) return false;
  if (!pdf.startsWith("endobj\n", start + form.length)) return false;
  const bytes = Buffer.from(pdf.slice(start, start + form.length), "latin1");
  return createHash("sha256").update(bytes).digest("hex") === form.sha256;
}

function parseBeechPdf(body: string): ParsedDepth | null {
  if (typeof body !== "string" || body.length > MAX_PDF_BYTES || !body.startsWith(PAGE_HEADER) ||
      /[^\x00-\xff]/.test(body)) return null;
  const length = /^([1-9]\d{0,4})>>\nstream\n/.exec(body.slice(PAGE_HEADER.length, PAGE_HEADER.length + 24));
  if (!length || +length[1] > MAX_CONTENT_BYTES) return null;
  const start = PAGE_HEADER.length + length[0].length;
  const end = start + Number(length[1]);
  if (!body.startsWith("\nendstream\nendobj\n1 0 obj\n<</Type /Pages\n/Kids [3 0 R ]\n/Count 1\n", end)) return null;

  const eof = /\nstartxref\n([1-9]\d{0,6})\n%%EOF\n?$/.exec(body.slice(-64));
  if (!eof || !only(body, /startxref/g) || !only(body, /%%EOF/g)) return null;
  const offset = Number(eof[1]);
  if (offset <= end || !body.startsWith("xref\n", offset)) return null;
  const pdf = body.slice(0, offset), trailer = body.slice(offset);
  const root = only(trailer, /\/Root (\d{1,4}) 0 R\b/g);
  if (!root || /\/Prev\b/.test(trailer) || !pdf.includes("\n" + root[1] + " 0 obj\n<<\n/Type /Catalog\n/Pages 1 0 R\n")) return null;
  if (!only(pdf, /\/Type\s*\/Page\b/g) || !only(pdf, /\/Contents\b/g) || !only(pdf, /\/TPL\d+/g) ||
      !only(pdf, /\n2 0 obj\n/g) || !only(pdf, /\n4 0 obj\n/g)) return null;
  const resources = pdf.slice(pdf.indexOf("\n2 0 obj\n")).split("\nendobj\n", 1)[0];
  if (!resources.includes("/XObject <<\n/TPL0 21 0 R\n>>") || !STATIC_TEMPLATES.every(form => matchesForm(pdf, form))) return null;
  try {
    const compressed = Buffer.from(body.slice(start, end), "latin1");
    const page = inflateSync(compressed, { maxOutputLength: MAX_CONTENT_BYTES });
    return parseBeechContent(page.toString("latin1"));
  } catch {
    return null;
  }
}

export const beechSource: DepthSource = {
  slug: "beech-mountain",
  url: "https://www.beechmountainresort.com/mountain/winter-trail-map/",
  feedUrl: "https://www.beechmountainresort.com/mpdf/conditions.php",
  format: "pdf",
  parse: parseBeechPdf,
};
