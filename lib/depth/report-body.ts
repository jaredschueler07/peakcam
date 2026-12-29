import { reportText } from "./parse";

export const MAX_BODY = 1_000_000;

export function only(text: string, pattern: RegExp) {
  const matches = text.matchAll(pattern);
  const first = matches.next();
  return !first.done && matches.next().done ? first.value : null;
}

export function reportBody(html: string, url: string, title: string) {
  if (typeof html !== "string" || !html || html.length > MAX_BODY) return null;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const open = only(clean, /<head\b[^<>]*>/gi);
  const close = only(clean, /<\/head>/gi);
  const start = only(clean, /<body\b[^<>]*>/gi);
  const end = only(clean, /<\/body>/gi);
  if (!open || !close || !start || !end || close.index >= start.index) return null;
  const head = clean.slice(open.index + open[0].length, close.index);
  const name = only(head, /<title>([^<>]+)<\/title>/gi)?.[1];
  const canonical = only(head, /<link\b[^<>]*\srel=["']canonical["'][^<>]*>/gi);
  if (!name || reportText(name) !== title || !canonical || /\shref=["']([^"']+)["']/i.exec(canonical[0])?.[1] !== url) return null;
  for (const tag of head.matchAll(/<meta\b[^<>]*\sproperty=["']og:url["'][^<>]*>/gi)) {
    if (/\scontent=["']([^"']+)["']/i.exec(tag[0])?.[1] !== url) return null;
  }
  return clean.slice(start.index + start[0].length, end.index);
}
