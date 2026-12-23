/** Official Big White webcams listing page. */
export const BIG_WHITE_PAGE = "https://www.bigwhite.com/mountain-conditions/webcams";

const ORIGIN = "https://www.bigwhite.com";
const ABOUT_PREFIX = "/mountain-conditions/webcams/";
const MAX_HTML_LENGTH = 2_000_000, MAX_FRAME_URL_LENGTH = 128, MAX_ARTICLE_DEPTH = 64;
const DUP = Symbol("dup");
const RAW_TAGS = new Set(["script", "style", "textarea", "title"]);
const SKIP_TAGS = new Set(["template", "noscript"]);
const WANT_BY_TAG = new Map([["article", new Set(["about", "class"])], ["img", new Set(["src"])]]);
const FRAME_PATH_RE = /^\/sites\/default\/files\/([a-z0-9]+)_([0-9]{1,9})\.jpg$/;
const TAG_Y = /[^\t\n\f\r >/]+/y, ATTR_Y = /[^\t\n\f\r =>/]+/y, UNQUOTED_Y = /[^\t\n\f\r >]+/y;
const ABOUT_TO_STEM = new Map([
  ["village-centre", "village"], ["happy-valley-2", "happyvalley"], ["pow", "powpow"], ["cliff", "cliff"],
  ["bullet", "bullet"], ["snow-ghost-2", "snowghost"], ["black-forest", "blackforest"], ["easy-street-3", "hwy33"],
  ["telus-park-2", "teluspark"], ["gem-lake-top", "gemlake"], ["westridge", "westridge"], ["tube-park-0", "tubepark"],
]);
const STEMS = new Set(ABOUT_TO_STEM.values());
const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const lowerAscii = (s) => s.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
const matchAt = (re, s, i) => { re.lastIndex = i; return re.exec(s)?.[0] ?? ""; };
const isWs = (c) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
const skipWs = (s, i) => { while (isWs(s[i])) i++; return i; };
const isBoundary = (c) => c === undefined || isWs(c);

function hasClass(value, target) {
  for (let i = value.indexOf(target); i !== -1; i = value.indexOf(target, i + 1))
    if (isBoundary(value[i - 1]) && isBoundary(value[i + target.length])) return true;
  return false;
}

function parseFrame(raw, allowRelative) {
  if (typeof raw !== "string" || !raw || raw.length > MAX_FRAME_URL_LENGTH) return null;
  const path = raw.startsWith(ORIGIN) ? raw.slice(ORIGIN.length) : allowRelative ? raw : "";
  const m = FRAME_PATH_RE.exec(path);
  return m && STEMS.has(m[1]) ? { stem: m[1], url: ORIGIN + path } : null;
}

/** @param {string} value @returns {boolean} */
export function isBigWhiteKey(value) { return typeof value === "string" && STEMS.has(value); }
/** @param {string | null | undefined} raw @returns {string | null} */
export function bigWhiteKey(raw) { return parseFrame(raw, false)?.stem ?? null; }

function skipComment(html, lt) {
  if (html.startsWith("<!-->", lt)) return lt + 5;
  if (html.startsWith("<!--->", lt)) return lt + 6;
  for (let i = html.indexOf("--", lt + 4); i !== -1; i = html.indexOf("--", i + 1)) {
    if (html[i + 2] === ">") return i + 3;
    if (html[i + 2] === "!" && html[i + 3] === ">") return i + 4;
  }
  return -1;
}

function skipRawText(html, from, tag) {
  for (let pos = from; (pos = html.indexOf("<", pos)) !== -1; pos++) {
    const after = pos + 2 + tag.length, b = html[after];
    if (html[pos + 1] === "/" && after < html.length && lowerAscii(html.slice(pos + 2, after)) === tag && (b === ">" || b === "/" || isWs(b))) {
      const gt = html.indexOf(">", after);
      return gt === -1 ? html.length : gt + 1;
    }
  }
  return html.length;
}

function readAttrs(html, pos, want) {
  const attrs = want ? Object.create(null) : null;
  while ((pos = skipWs(html, pos)) < html.length) {
    const ch = html[pos];
    if (ch === ">") return { end: pos + 1, attrs };
    if (ch === "/") { pos++; continue; }
    const rawKey = matchAt(ATTR_Y, html, pos), key = attrs ? lowerAscii(rawKey) : "";
    const keep = want !== null && want.has(key);
    pos = skipWs(html, pos + rawKey.length);
    let val = null;
    if (html[pos] === "=") {
      pos = skipWs(html, pos + 1);
      const q = html[pos];
      if (!q) return null;
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, pos + 1);
        if (close === -1) return null;
        if (keep) val = html.slice(pos + 1, close);
        pos = close + 1;
      } else {
        const rawVal = matchAt(UNQUOTED_Y, html, pos);
        if (keep) val = rawVal;
        pos += rawVal.length;
      }
    }
    if (keep) attrs[key] = key in attrs ? DUP : val;
  }
  return null;
}

/** @param {string} html @returns {Record<string, string>} */
export function parseBigWhiteFrames(html) {
  if (typeof html !== "string" || !html || html.length > MAX_HTML_LENGTH) return {};
  const frames = new Map(), stack = [], ignored = [], ignoredCounts = { template: 0, noscript: 0 };
  let overflow = 0;

  for (let pos = 0; pos < html.length; ) {
    const lt = html.indexOf("<", pos);
    if (lt === -1 || lt + 1 >= html.length) break;
    const next = html.charCodeAt(lt + 1);
    if (next === 33) {
      pos = html.startsWith("<!--", lt) ? skipComment(html, lt) : html.indexOf(">", lt + 2) + 1;
      if (pos <= 0) break;
      continue;
    }
    const closing = next === 47, start = lt + (closing ? 2 : 1);
    if (!isAlpha(html.charCodeAt(start))) { pos = start; continue; }
    const name = lowerAscii(matchAt(TAG_Y, html, start)), afterName = start + name.length;
    if (closing) {
      const gt = html.indexOf(">", afterName);
      if (gt === -1) break;
      pos = gt + 1;
      if (SKIP_TAGS.has(name) && ignoredCounts[name] > 0) {
        while (ignored.length) { const p = ignored.pop(); ignoredCounts[p]--; if (p === name) break; }
      } else if (!ignored.length && name === "article") {
        if (overflow) overflow--;
        else if (stack.length) {
          const f = stack.pop();
          if (f && (f.conflicted || f.url)) {
            const prev = frames.get(f.stem);
            frames.set(f.stem, f.conflicted || (prev !== undefined && prev !== f.url) ? null : f.url);
          }
        }
      }
      continue;
    }
    const parsed = readAttrs(html, afterName, WANT_BY_TAG.get(name) ?? null);
    if (!parsed) break;
    pos = parsed.end;
    if (RAW_TAGS.has(name)) { pos = skipRawText(html, pos, name); continue; }
    if (SKIP_TAGS.has(name)) { ignored.push(name); ignoredCounts[name]++; continue; }
    if (ignored.length) continue;
    if (name === "article") {
      if (stack.length >= MAX_ARTICLE_DEPTH) { overflow++; continue; }
      const { about, class: cls } = parsed.attrs;
      const stem = typeof about === "string" && typeof cls === "string" && about.startsWith(ABOUT_PREFIX) && hasClass(cls, "webcam-panel")
        ? ABOUT_TO_STEM.get(about.slice(ABOUT_PREFIX.length)) : null;
      stack.push(stem ? { stem, url: null, conflicted: false } : null);
    } else if (name === "img" && !overflow && stack.length) {
      const f = stack[stack.length - 1];
      if (!f || f.conflicted) continue;
      if (parsed.attrs.src === DUP) { f.conflicted = true; f.url = null; continue; }
      const hit = parseFrame(parsed.attrs.src, true);
      if (hit?.stem === f.stem) {
        if (f.url === null) f.url = hit.url;
        else if (f.url !== hit.url) { f.conflicted = true; f.url = null; }
      }
    }
  }
  return Object.fromEntries([...frames].filter(([, url]) => url));
}
