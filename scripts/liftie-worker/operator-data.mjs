// Operator scripts are untrusted data. Accept only a JSON object assigned to
// the expected feed. Never interpret expressions, follow redirects or run JS.
import select from "./vendor/liftie/lib/select.js";
import { allText } from "./vendor/liftie/lib/tools/domutil.js";

function readFeed(dom, assignment) {
  for (const script of select(dom, "script")) {
    const text = allText(script);
    const match = assignment.exec(text);
    if (!match) continue;
    const start = match.index + match[0].length;
    // Ignore unrelated statements before/after the assignment. Scan once to
    // find the end of its object, respecting escaped quotes and nested JSON.
    let quoted = false;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (quoted && ch === "\\") { i++; continue; }
      if (ch === '"') quoted = !quoted;
      if (quoted) continue;
      if (ch === "{") depth++;
      if (ch === "}" && --depth === 0) {
        if (!/^\s*(?:;|$)/.test(text.slice(i + 1))) return null;
        try { return JSON.parse(text.slice(start, i + 1)); }
        catch { return null; }
      }
    }
    return null;
  }
  return null;
}

const states = ["closed", "open", "hold", "scheduled"];

export function parseVail(dom) {
  const rows = readFeed(dom, /(?:^|;)\s*(?:window\.)?FR\.TerrainStatusFeed\s*=\s*(?=\{)/)?.Lifts;
  if (!Array.isArray(rows)) return {};
  return Object.fromEntries(rows
    .filter(row => typeof row?.Name === "string" && Number.isInteger(row.Status) && states[row.Status])
    .map(row => [row.Name.trim(), states[row.Status]]));
}

export function parseAlta(dom) {
  const rows = readFeed(dom, /(?:^|;)\s*window\.Alta\s*=\s*(?=\{)/)?.liftStatus?.lifts;
  if (!Array.isArray(rows)) return {};
  return Object.fromEntries(rows
    .filter(row => typeof row?.name === "string" && typeof row.open === "boolean")
    .map(row => [row.name.trim(), row.open ? "open" : "closed"]));
}
