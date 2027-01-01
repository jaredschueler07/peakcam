/**
 * The page a signup email link opens. Opening it changes nothing: the one-time
 * hash is spent only when the visitor presses the button, which POSTs back to
 * /auth/callback.
 *
 * Mail scanners and link previews fetch every link in a message, some of them
 * in a real browser that runs scripts. While a GET did the confirming, the
 * scanner's visit used up the hash and the person who clicked next was told
 * the link had expired. So nothing here may submit the form by itself.
 *
 * Plain HTML from the route handler rather than an app page, on purpose: the
 * address of this page contains the hash, and app pages load the analytics and
 * ad tags, which read the address. The page sets its own no-referrer policy so
 * /auth, which does load them, can't read the address back as its referrer;
 * next.config.ts replaces a Referrer-Policy header set by a route.
 */

/** Supabase hashes are hex, with a `pkce_` prefix for PKCE signups. */
export function isTokenHash(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[\w-]{1,256}$/.test(value);
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ESCAPES[char]);

// A second press while the first is still loading would send the hash twice and
// show the "already used" answer. Without scripts the form still works.
const PRESS_ONCE = `(function(){var f=document.querySelector("form"),b=f.querySelector("button"),t=b.textContent;f.addEventListener("submit",function(){b.disabled=true;b.textContent="Confirming…"});window.addEventListener("pageshow",function(){b.disabled=false;b.textContent=t})})()`;

/** `next` must already be a safe same-origin path (resolveNext). */
export function confirmPageHtml(tokenHash: string, next: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>Confirm your email | PeakCam</title>
<style>
body{margin:0;min-height:100vh;background:#f2e8d1;color:#2a1f14;font:16px/1.6 system-ui,-apple-system,Arial,sans-serif}
main{max-width:28rem;margin:0 auto;padding:32px 16px}
.brand{margin:0 0 24px;font:bold italic 28px Georgia,serif}.brand span{color:#a93f20}
section{border:1px solid #2a1f14;border-radius:16px;background:#faf4e6;padding:24px}
h1{margin:0 0 12px;font:700 28px/1.2 Georgia,serif}p{margin:0 0 20px}
button{width:100%;min-height:48px;border:1px solid #2a1f14;border-radius:24px;background:#a93f20;color:#faf4e6;font:inherit;font-weight:bold;cursor:pointer}
button:focus-visible{outline:3px solid #2a1f14;outline-offset:3px}button:disabled{background:#685342;cursor:default}
</style></head>
<body><main><p class="brand">Peak<span>Cam</span></p><section>
<h1>One more tap</h1>
<p>Confirm your email to finish creating your PeakCam account. You’ll sign in next.</p>
<form method="post" action="/auth/callback">
<input type="hidden" name="token_hash" value="${escapeHtml(tokenHash)}">
<input type="hidden" name="type" value="signup">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<button type="submit">Confirm my email</button>
</form></section></main>
<script>${PRESS_ONCE}</script></body></html>
`;
}
