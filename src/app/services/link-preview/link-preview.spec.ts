import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLinkPreviewCache,
  getLinkPreview,
  isBlockedIp,
  LinkPreviewUpstreamError,
  parseLinkPreviewHtml,
} from "./link-preview.service";

describe("link-preview.service (Item 4)", () => {
  beforeEach(() => {
    clearLinkPreviewCache();
  });

  it("bloqueia IPs privados, loopback, link-local, metadata e IPv6 reservados", () => {
    expect(isBlockedIp("127.0.0.1")).toBe(true);
    expect(isBlockedIp("10.0.0.5")).toBe(true);
    expect(isBlockedIp("172.16.10.1")).toBe(true);
    expect(isBlockedIp("192.168.1.1")).toBe(true);
    expect(isBlockedIp("169.254.169.254")).toBe(true);
    expect(isBlockedIp("::1")).toBe(true);
    expect(isBlockedIp("fc00::1")).toBe(true);
    expect(isBlockedIp("fe80::1")).toBe(true);
    expect(isBlockedIp("::ffff:127.0.0.1")).toBe(true);

    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("extrai Open Graph, Twitter Card, fallbacks e resolve imagem/favicon relativos", () => {
    const html = `
      <html>
        <head>
          <title>Título Fallback &amp; Teste</title>
          <meta name="description" content="Descrição padrão" />
          <meta property="og:title" content="Hermes &quot;Chat&quot;" />
          <meta property="og:description" content="Comunicação rápida" />
          <meta property="og:image" content="/assets/og.png" />
          <meta property="og:site_name" content="Hermes" />
          <link rel="icon" href="/favicon.svg" />
        </head>
      </html>
    `;
    const parsed = parseLinkPreviewHtml(html, "https://www.example.com/post/1");
    expect(parsed).toEqual({
      url: "https://www.example.com/post/1",
      domain: "example.com",
      title: 'Hermes "Chat"',
      description: "Comunicação rápida",
      image: "https://www.example.com/assets/og.png",
      siteName: "Hermes",
      favicon: "https://www.example.com/favicon.svg",
    });

    const fallbackHtml = `
      <html><head>
        <title>Fallback Title</title>
        <meta name="twitter:description" content="Via Twitter" />
        <meta name="twitter:image" content="javascript:alert(1)" />
      </head></html>
    `;
    const fallback = parseLinkPreviewHtml(fallbackHtml, "https://docs.elysium.dev/");
    expect(fallback.title).toBe("Fallback Title");
    expect(fallback.description).toBe("Via Twitter");
    expect(fallback.image).toBeNull();
    expect(fallback.favicon).toBe("https://docs.elysium.dev/favicon.ico");
  });

  it("rejeita protocolos não http(s), credenciais, porta não padrão e IPs privados", async () => {
    const lookup = vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const fetchImpl = vi.fn();

    await expect(getLinkPreview("javascript:alert(1)", { lookup, fetchImpl })).rejects.toThrow();
    await expect(getLinkPreview("file:///etc/passwd", { lookup, fetchImpl })).rejects.toThrow();
    await expect(getLinkPreview("https://user:pass@example.com", { lookup, fetchImpl })).rejects.toThrow();
    await expect(getLinkPreview("https://example.com:8443", { lookup, fetchImpl })).rejects.toThrow();
    await expect(getLinkPreview("http://127.0.0.1/admin", { lookup, fetchImpl })).rejects.toThrow();

    const privateLookup = vi.fn().mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    await expect(
      getLinkPreview("https://metadata.example", { lookup: privateLookup, fetchImpl }),
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("bloqueia redirect para IP privado e excesso de redirects", async () => {
    const lookup = vi.fn(async (host: string) => {
      if (host === "internal.example") return [{ address: "10.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    });

    const redirectToPrivate = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "http://internal.example/secret" },
      }),
    );

    await expect(
      getLinkPreview("https://public.example", { lookup, fetchImpl: redirectToPrivate }),
    ).rejects.toThrow();

    const loopFetch = vi.fn().mockImplementation(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://public.example/loop" },
      }),
    );
    await expect(
      getLinkPreview("https://public.example/start", { lookup, fetchImpl: loopFetch }),
    ).rejects.toBeInstanceOf(LinkPreviewUpstreamError);
  });

  it("rejeita content-type não HTML, body acima do limite e timeout", async () => {
    const lookup = vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);

    const pdfFetch = vi.fn().mockResolvedValue(
      new Response("%PDF-1.4", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(
      getLinkPreview("https://public.example/file.pdf", { lookup, fetchImpl: pdfFetch }),
    ).rejects.toBeInstanceOf(LinkPreviewUpstreamError);

    const hugeFetch = vi.fn().mockResolvedValue(
      new Response("a".repeat(600 * 1024), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    await expect(
      getLinkPreview("https://public.example/huge", { lookup, fetchImpl: hugeFetch }),
    ).rejects.toBeInstanceOf(LinkPreviewUpstreamError);

    const abortFetch = vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError"));
    await expect(
      getLinkPreview("https://public.example/slow", { lookup, fetchImpl: abortFetch }),
    ).rejects.toBeInstanceOf(LinkPreviewUpstreamError);
  });

  it("faz cache do resultado por URL normalizada dentro do TTL", async () => {
    const lookup = vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        '<html><head><meta property="og:title" content="Cached Page"></head></html>',
        { status: 200, headers: { "content-type": "text/html" } },
      ),
    );
    let currentTime = 1_000_000;
    const now = () => currentTime;

    const first = await getLinkPreview("https://example.com/article", { lookup, fetchImpl, now });
    const second = await getLinkPreview("https://example.com/article", { lookup, fetchImpl, now });

    expect(first.title).toBe("Cached Page");
    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    currentTime += 61 * 60 * 1000;
    fetchImpl.mockResolvedValueOnce(
      new Response(
        '<html><head><meta property="og:title" content="Refreshed Page"></head></html>',
        { status: 200, headers: { "content-type": "text/html" } },
      ),
    );
    const third = await getLinkPreview("https://example.com/article", { lookup, fetchImpl, now });
    expect(third.title).toBe("Refreshed Page");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
