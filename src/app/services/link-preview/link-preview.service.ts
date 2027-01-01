import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import { ValidationError } from "../../@types/errors/validation-error";

export interface LinkPreviewResult {
  url: string;
  domain: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
  favicon: string | null;
}

export interface LinkPreviewDeps {
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 4500;
const MAX_BODY_BYTES = 512 * 1024;
const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

interface CacheEntry {
  value: LinkPreviewResult;
  expiresAt: number;
}

const previewCache = new Map<string, CacheEntry>();

export function clearLinkPreviewCache(): void {
  previewCache.clear();
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    value = (value << 8) | num;
  }
  return value >>> 0;
}

function inCidr4(ipInt: number, base: string, bits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Bloqueia IPs privados, loopback, link-local, metadata e reservados (SSRF).
 */
export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const kind = net.isIP(ip);
  if (kind === 4) {
    const num = ipv4ToInt(ip);
    if (num === null) return true;
    return (
      inCidr4(num, "0.0.0.0", 8) ||
      inCidr4(num, "10.0.0.0", 8) ||
      inCidr4(num, "100.64.0.0", 10) ||
      inCidr4(num, "127.0.0.0", 8) ||
      inCidr4(num, "169.254.0.0", 16) ||
      inCidr4(num, "172.16.0.0", 12) ||
      inCidr4(num, "192.0.0.0", 24) ||
      inCidr4(num, "192.0.2.0", 24) ||
      inCidr4(num, "192.168.0.0", 16) ||
      inCidr4(num, "198.18.0.0", 15) ||
      inCidr4(num, "198.51.100.0", 24) ||
      inCidr4(num, "203.0.113.0", 24) ||
      inCidr4(num, "224.0.0.0", 4) ||
      inCidr4(num, "240.0.0.0", 4)
    );
  }

  if (kind === 6) {
    if (ip === "::" || ip === "::1") return true;
    // IPv4-mapped IPv6 (ex.: ::ffff:127.0.0.1 ou ::ffff:7f00:1)
    if (ip.startsWith("::ffff:")) {
      const tail = ip.slice(7);
      if (net.isIP(tail) === 4) return isBlockedIp(tail);
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIp(v4);
      }
      return true;
    }
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if (Number.isNaN(firstHextet)) return true;
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }

  return true;
}

function validateTargetUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw new ValidationError("URL inválida");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError("URL inválida");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError("Protocolo não permitido");
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError("URL com credenciais não é permitida");
  }
  const allowedPort = parsed.protocol === "http:" ? "80" : "443";
  if (parsed.port && parsed.port !== allowedPort) {
    throw new ValidationError("Porta não permitida");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new ValidationError("Host não permitido");
  }
  return parsed;
}

async function assertSafeHost(
  url: URL,
  lookup: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      throw new ValidationError("Endereço IP não permitido");
    }
    return;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname);
  } catch {
    throw new ValidationError("Não foi possível resolver o host");
  }
  if (!addresses.length) {
    throw new ValidationError("Não foi possível resolver o host");
  }
  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new ValidationError("Endereço IP não permitido");
    }
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tag)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(val.trim());
  }
  return attrs;
}

function resolveSafeHttpUrl(raw: string | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    if (resolved.username || resolved.password) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function cleanText(value: string | undefined, maxLen: number): string | null {
  if (!value) return null;
  const normalized = decodeHtmlEntities(value).replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized;
}

export function parseLinkPreviewHtml(html: string, finalUrl: string): LinkPreviewResult {
  const metaMap = new Map<string, string>();
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    const attrs = parseAttributes(tag);
    const key = (attrs.property || attrs.name || "").toLowerCase();
    const content = attrs.content;
    if (key && content && !metaMap.has(key)) {
      metaMap.set(key, content);
    }
  }

  let faviconRaw: string | undefined;
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    const attrs = parseAttributes(tag);
    const rel = (attrs.rel || "").toLowerCase();
    if (rel === "icon" || rel === "shortcut icon" || rel.split(/\s+/).includes("icon")) {
      if (attrs.href) {
        faviconRaw = attrs.href;
        break;
      }
    }
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = cleanText(
    metaMap.get("og:title") ?? metaMap.get("twitter:title") ?? titleMatch?.[1],
    180,
  );
  const description = cleanText(
    metaMap.get("og:description") ??
      metaMap.get("twitter:description") ??
      metaMap.get("description"),
    320,
  );
  const siteName = cleanText(metaMap.get("og:site_name"), 80);
  const image = resolveSafeHttpUrl(
    metaMap.get("og:image") ?? metaMap.get("og:image:url") ?? metaMap.get("twitter:image"),
    finalUrl,
  );
  const parsedFinal = new URL(finalUrl);
  const domain = parsedFinal.hostname.replace(/^www\./i, "");
  const favicon =
    resolveSafeHttpUrl(faviconRaw, finalUrl) ?? `${parsedFinal.origin}/favicon.ico`;

  return {
    url: finalUrl,
    domain,
    title,
    description,
    image,
    siteName,
    favicon,
  };
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("UPSTREAM_TOO_LARGE");
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("UPSTREAM_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

function setCachedPreview(key: string, value: LinkPreviewResult, nowMs: number): void {
  if (previewCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey) previewCache.delete(oldestKey);
  }
  previewCache.set(key, { value, expiresAt: nowMs + CACHE_TTL_MS });
}

export class LinkPreviewUpstreamError extends Error {
  constructor(message = "Não foi possível carregar o preview do link") {
    super(message);
    this.name = "LinkPreviewUpstreamError";
  }
}

export async function getLinkPreview(
  rawUrl: string,
  deps: LinkPreviewDeps = {},
): Promise<LinkPreviewResult> {
  const lookup =
    deps.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true }));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());

  let currentUrl = validateTargetUrl(rawUrl);
  const cacheKey = currentUrl.toString();
  const cached = previewCache.get(cacheKey);
  if (cached && cached.expiresAt > now()) {
    return cached.value;
  }
  if (cached) previewCache.delete(cacheKey);

  await assertSafeHost(currentUrl, lookup);

  let response: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "HermesLinkPreview/1.0 (+https://hermes.elysiummcz.qd.je)",
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        },
      });
    } catch {
      throw new LinkPreviewUpstreamError("Tempo esgotado ou falha ao acessar o link");
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop >= MAX_REDIRECTS) {
        throw new LinkPreviewUpstreamError("Redirecionamento inválido ou excessivo");
      }
      const nextRaw = new URL(location, currentUrl.toString()).toString();
      currentUrl = validateTargetUrl(nextRaw);
      await assertSafeHost(currentUrl, lookup);
      continue;
    }

    break;
  }

  if (!response || !response.ok) {
    throw new LinkPreviewUpstreamError("Conteúdo indisponível");
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
    throw new LinkPreviewUpstreamError("Tipo de conteúdo não suportado para preview");
  }

  let html: string;
  try {
    html = await readBodyWithLimit(response, MAX_BODY_BYTES);
  } catch {
    throw new LinkPreviewUpstreamError("Página muito grande para gerar preview");
  }

  const finalUrl = currentUrl.toString();
  const result = parseLinkPreviewHtml(html, finalUrl);
  const nowMs = now();
  setCachedPreview(cacheKey, result, nowMs);
  if (finalUrl !== cacheKey) {
    setCachedPreview(finalUrl, result, nowMs);
  }
  return result;
}
