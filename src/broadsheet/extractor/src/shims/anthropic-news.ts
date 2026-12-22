import { parseHTML } from "linkedom";
import type { Browser } from "playwright";
import type { RawShimItem, SiteShim } from "./types.js";

const NEWS_URL = "https://www.anthropic.com/news";
const MAX_ITEMS = 30;

const CATEGORY_PATHS = new Set([
  "/news",
  "/news/announcements",
  "/news/policy",
  "/news/features",
  "/news/safeguards",
  "/news/security",
  "/news/partnerships",
  "/news/product",
  "/news/company",
  "/news/research",
]);

function cleanText(raw: string | null | undefined): string {
  return (raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function clampToNow(d: Date): string {
  const now = new Date();
  if (Number.isNaN(d.valueOf()) || d.getTime() > now.getTime()) {
    return now.toISOString();
  }
  return d.toISOString();
}

function parseTimeElement(timeEl: Element | null | undefined): string {
  if (!timeEl) return new Date().toISOString();
  const dt = timeEl.getAttribute("datetime");
  if (dt) {
    const parsed = new Date(dt);
    if (!Number.isNaN(parsed.valueOf())) return clampToNow(parsed);
  }
  const text = cleanText(timeEl.textContent);
  if (text) {
    // Handles formats like "Dec 21, 2026" or "December 21, 2026"
    const parsed = new Date(`${text} UTC`);
    if (!Number.isNaN(parsed.valueOf())) return clampToNow(parsed);
  }
  return new Date().toISOString();
}

function resolveCanonicalUrl(rawHref: string, baseUrl: string): URL | null {
  const href = rawHref.trim();
  if (!href || href.startsWith("#") || href.startsWith("javascript:")) return null;
  try {
    const resolved = new URL(href, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    resolved.search = "";
    resolved.hash = "";
    return resolved;
  } catch {
    return null;
  }
}

export function extractAnthropicNewsFromHtml(
  html: string,
  baseUrl: string = NEWS_URL
): RawShimItem[] {
  const { document } = parseHTML(html);
  const items: RawShimItem[] = [];
  const seen = new Set<string>();

  // 1. Featured cards (nested <article> elements inside the page wrapper <article>)
  for (const card of Array.from(document.querySelectorAll("article article"))) {
    if (items.length >= MAX_ITEMS) break;

    const heading = card.querySelector("h1, h2, h3, h4");
    const title = cleanText(heading?.textContent);
    if (title.length < 8) continue;

    const titleLink =
      heading?.closest("a[href]") ||
      Array.from(card.querySelectorAll("a[href]")).find((a) =>
        a.querySelector("h1, h2, h3, h4")
      );
    const resolved = resolveCanonicalUrl(titleLink?.getAttribute("href") || "", baseUrl);
    if (!resolved) continue;

    const canonicalUrl = resolved.toString();
    if (seen.has(canonicalUrl)) continue;

    const publishedAt = parseTimeElement(card.querySelector("time"));

    const imgEl = card.querySelector("img");
    const rawImg = imgEl?.getAttribute("src") || imgEl?.getAttribute("data-src");
    let sourceImageUrl: string | undefined;
    if (rawImg && !rawImg.startsWith("data:")) {
      try {
        sourceImageUrl = new URL(rawImg, baseUrl).toString();
      } catch {
        // ignore invalid image URL
      }
    }

    const paragraphs = Array.from(card.querySelectorAll("p"))
      .map((p) => cleanText(p.textContent))
      .filter((text) => text.length >= 25 && text !== title);
    const summaryRaw = paragraphs[0]?.slice(0, 320);

    seen.add(canonicalUrl);
    items.push({
      guid: `anthropic-news:${resolved.pathname}`,
      canonicalUrl,
      title,
      author: "Anthropic",
      publishedAt,
      summaryRaw,
      sourceImageUrl,
    });
  }

  // 2. Chronological news list rows (<li> elements containing <time> and article links)
  for (const li of Array.from(document.querySelectorAll("li"))) {
    if (items.length >= MAX_ITEMS) break;

    const timeEl = li.querySelector("time");
    if (!timeEl) continue;

    const anchors = Array.from(li.querySelectorAll("a[href]"));
    if (anchors.length === 0) continue;

    const titleAnchor =
      anchors.find((a) => {
        const cls = a.getAttribute("class") || "";
        return cls.includes("title-link") || cls.includes("details-title");
      }) ||
      anchors.find((a) => {
        const resolved = resolveCanonicalUrl(a.getAttribute("href") || "", baseUrl);
        if (!resolved || CATEGORY_PATHS.has(resolved.pathname.toLowerCase())) return false;
        return cleanText(a.textContent).length >= 10;
      });

    if (!titleAnchor) continue;
    const rawHref = titleAnchor.getAttribute("href") || "";
    const resolved = resolveCanonicalUrl(rawHref, baseUrl);
    if (!resolved || CATEGORY_PATHS.has(resolved.pathname.toLowerCase())) continue;

    const canonicalUrl = resolved.toString();
    if (seen.has(canonicalUrl)) continue;

    const title = cleanText(titleAnchor.textContent);
    if (title.length < 8 || title.length > 260) continue;

    const summaryAnchor = anchors.find((a) => {
      if (a === titleAnchor) return false;
      const cls = a.getAttribute("class") || "";
      if (cls.includes("above-link") || cls.includes("details-description")) {
        return cleanText(a.textContent).length >= 20;
      }
      const sameHref = resolveCanonicalUrl(a.getAttribute("href") || "", baseUrl);
      const text = cleanText(a.textContent);
      return sameHref?.toString() === canonicalUrl && text !== title && text.length >= 20;
    });

    const summaryText =
      cleanText(summaryAnchor?.textContent) ||
      cleanText(li.querySelector("p")?.textContent);
    const summaryRaw =
      summaryText && summaryText !== title && summaryText.length >= 20
        ? summaryText.slice(0, 320)
        : undefined;

    seen.add(canonicalUrl);
    items.push({
      guid: `anthropic-news:${resolved.pathname}`,
      canonicalUrl,
      title,
      author: "Anthropic",
      publishedAt: parseTimeElement(timeEl),
      summaryRaw,
    });
  }

  return items;
}

export const anthropicNewsShim: SiteShim = {
  id: "anthropic-news",
  name: "Anthropic News",
  matchDomains: ["www.anthropic.com", "anthropic.com"],

  async discoverItems(siteUrl: string, _browser: Browser): Promise<RawShimItem[]> {
    let targetUrl = NEWS_URL;
    try {
      const parsed = new URL(siteUrl);
      if (parsed.pathname.startsWith("/news")) {
        targetUrl = siteUrl;
      }
    } catch {
      targetUrl = NEWS_URL;
    }

    const res = await fetch(targetUrl, {
      headers: {
        "User-Agent": process.env.USER_AGENT || "Broadsheet/1.0 (Feed Reader)",
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      },
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${targetUrl}`);
    }
    const html = await res.text();
    return extractAnthropicNewsFromHtml(html, res.url || targetUrl);
  },
};
