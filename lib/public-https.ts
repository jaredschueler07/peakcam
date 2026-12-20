// Server-only transport for URLs supplied by third parties. Every connection
// uses a fresh socket with a validating DNS lookup. Node receives only the
// checked addresses while Host, SNI and certificate checks use the URL host.
import dns from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { IncomingMessage } from "node:http";

// Fail closed on IANA special-purpose ranges, including mapped/transition
// addresses. Only global unicast is eligible on IPv6.
const special = new BlockList();
for (const cidr of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
  "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
  "224.0.0.0/4", "240.0.0.0/4", "168.63.129.16/32", // Azure platform
  "2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20",
]) {
  const [address, prefix] = cidr.split("/");
  special.addSubnet(address, Number(prefix), address.includes(":") ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !special.check(address, "ipv4");
  return !address.includes("%") && isIP(address) === 6 &&
    globalV6.check(address, "ipv6") && !special.check(address, "ipv6");
}

export function isPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPublicAddress(host);
  return host.includes(".") && !/(^|\.)(localhost|local|internal|home\.arpa)$/.test(host);
}

export const publicLookup: LookupFunction = (hostname, options, callback) => {
  // Block the entire answer if any record is unsafe, including mixed A/AAAA.
  dns.lookup(hostname, { all: true }).then((answers) => {
    if (!answers.length || answers.some(({ address }) => !isPublicAddress(address))) {
      callback(new Error("Non-public destination"), "");
      return;
    }
    if (options.all) callback(null, answers);
    else callback(null, answers[0].address, answers[0].family);
  }, () => callback(new Error("Destination lookup failed"), ""));
};

async function boundedBytes(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  if (Number(response.headers["content-length"]) > maxBytes) {
    response.destroy();
    throw new Error("Response too large");
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of response) {
    length += chunk.length;
    if (length > maxBytes) throw new Error("Response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function boundedText(response: IncomingMessage, maxBytes: number): Promise<string> {
  return (await boundedBytes(response, maxBytes)).toString("utf8");
}

interface RequestOptions {
  signal: AbortSignal;
  headers: Record<string, string>;
  body?: string;
  // Omit to discard the response immediately (webhooks).
  maxBytes?: number;
}

export const publicHttps = {
  async bytes(url: URL, options: RequestOptions) {
    // Node skips lookup for literal IPs, so check those at admission too.
    if (url.protocol !== "https:" || url.username || url.password || !isPublicHostname(url.hostname)) {
      throw new Error("Invalid HTTPS destination");
    }
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = https.request(url, {
        method: options.body == null ? "GET" : "POST",
        agent: false,
        lookup: publicLookup,
        headers: options.headers,
        signal: options.signal,
      }, resolve);
      req.on("error", reject);
      req.end(options.body);
    });
    // https.request does not follow redirects. Never read error/redirect
    // bodies, nor try to decompress an untrusted stream.
    const status = res.statusCode ?? 0;
    const type = res.headers["content-type"] ?? "";
    if (!options.maxBytes || status < 200 || status >= 300) {
      res.destroy();
      return { status, type, data: Buffer.alloc(0), location: res.headers.location };
    }
    if (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity") {
      res.destroy();
      throw new Error("Unexpected encoding");
    }
    return { status, type, data: await boundedBytes(res, options.maxBytes), location: undefined };
  },
  async request(url: URL, options: RequestOptions) {
    const { status, type, data } = await publicHttps.bytes(url, options);
    return { status, type, text: data.toString("utf8") };
  },
};
