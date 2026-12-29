import { localReportTime, reportText } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const URL = "https://skitheloup.org/mountain/conditions-weather/";

function only(text: string, pattern: RegExp) {
  const matches = text.matchAll(pattern);
  const first = matches.next();
  return !first.done && matches.next().done ? first.value : null;
}

function parseLoup(html: string): ParsedDepth | null {
  if (typeof html !== "string" || !html || html.length > 1_000_000) return null;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const headEnd = only(clean, /<\/head>/gi);
  if (!headEnd) return null;
  const head = clean.slice(0, headEnd.index);
  const title = only(head, /<title>([^<>]+)<\/title>/gi);
  const canonical = only(head, /<link\b[^<>]*\srel=["']canonical["'][^<>]*>/gi);
  if (!title || reportText(title[1]) !== "Conditions & Weather – Ski The Loup" ||
      !canonical || /\shref=["']([^"']+)["']/i.exec(canonical[0])?.[1] !== URL) return null;

  const open = only(clean, /<article\b[^<>]*\sid="post-3390"[^<>]*>/gi);
  const close = only(clean, /<\/article>/gi);
  if (!open || !close || open.index <= headEnd.index) return null;
  const article = clean.slice(open.index + open[0].length, close.index);
  const text = reportText(article);
  if (/closed for (?:the )?season/i.test(text) || !only(text, /\bBase Snow\b/gi)) return null;

  // The status and grooming tables each have their own, often newer, "As of" date.
  // Match only the caption attached to the base/top/season table.
  for (const figure of article.matchAll(/<figure\b[^<>]*>([\s\S]{1,5000}?)<\/figure>/gi)) {
    const table = /^\s*<table\b[^<>]*>([\s\S]+?)<\/table>\s*<figcaption class="wp-element-caption">As of (\d{1,2})\/(\d{1,2})\/(\d{2}|20\d{2})<\/figcaption>\s*$/i.exec(figure[1]);
    if (!table) continue;
    const cells = [...table[1].matchAll(/<td\b[^<>]*>([\s\S]*?)<\/td>/gi)].map((m) => reportText(m[1]));
    if (cells.length !== 6 || cells[0] !== "Base Snow" || cells[1] !== "Top Snow" || cells[2] !== "Season Snowfall") continue;
    if (!cells.slice(3).every((v) => /^\d{1,4}["″]$/.test(v))) return null;
    const depth = Number(cells[3].slice(0, -1));
    if (depth < 1 || depth > 600) return null;
    const [, , month, day, year] = table;
    // Conservative start of the reported Pacific day. Normal sync enforces freshness.
    const date = [year.length === 2 ? "20" + year : year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
    const observedAt = localReportTime(date + " 00:00", "America/Los_Angeles");
    return observedAt ? { minIn: depth, maxIn: depth, observedAt, label: "Base (date only)" } : null;
  }
  return null;
}

export const loupSources: DepthSource[] = [{ slug: "loup-loup", url: URL, parse: parseLoup }];
