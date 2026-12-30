import { combineChunks, isChunkLike, stringFromBase64URL } from "@supabase/ssr";

// A truncated or malformed base64 cookie can throw inside @supabase/ssr
// before getUser runs. Recover only this project's broken session, leaving
// the code verifier and other cookies intact. Supabase still verifies identity.
export async function unreadableSessionCookies(url: string, cookies: { name: string; value: string }[]) {
  const key = "sb-" + new URL(url).hostname.split(".")[0] + "-auth-token";
  const parts = new Map(cookies.filter(c => isChunkLike(c.name, key)).map(c => [c.name, c.value]));
  if (!parts.size) return [];

  const value = await combineChunks(key, name => parts.get(name));
  if (!value) return Array.from(parts.keys());
  if (!value.startsWith("base64-")) return []; // Legacy plain JSON.
  try {
    JSON.parse(stringFromBase64URL(value.slice("base64-".length)));
    return [];
  } catch {
    return Array.from(parts.keys());
  }
}
