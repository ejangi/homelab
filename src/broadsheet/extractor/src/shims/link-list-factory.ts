import { parseHTML } from "linkedom";
import type { Browser } from "playwright";
import type { RawShimItem, SiteShim } from "./types.js";

const DEFAULT_UA =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

export interface LinkListShimConfig {
  id: string;
  name: string;
  matchDomains: string[];
  matchUrlPattern?: RegExp;
  author?: string;
  /** Default "browser" (Playwright). Use "http" for SSR sites that return full HTML over fetch. */
  fetchMode?: "browser" | "http";
  /** Optional transform to navigate from a homepage URL to the site's news listing URL. */
  resolveListUrl?: (siteUrl: string) => string;
  /** Regex tested against the pathname (or full URL) to identify real article links. */
  linkPattern: RegExp;
  /** Optional regex to exclude non-article links (e.g. /schedule/, /tickets/). */
  excludePattern?: RegExp;
  /** Strip query params when building canonicalUrl/guid (useful for tracking params like ?ab=). */
  stripQueryParams?: boolean;
  /** Optional title cleanup hook to strip UI chrome (e.g. "Read Now", duplicated headings). */
  cleanTitle?: (rawTitle: string, href: string) => string;
  /** Optional minimum title length (default 14). */
  minTitleLength?: number;
  /** Max items to return per poll (default 25). */
  maxItems?: number;
}

function dedupeDoubledTitle(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length >= 20 && trimmed.length % 2 === 0) {
    const half = trimmed.length / 2;
    if (trimmed.slice(0, half) === trimmed.slice(half)) {
      return trimmed.slice(0, half).trim();
    }
  }
  return trimmed;
}

function clampToNow(d: Date): string {
  const now = new Date();
  if (Number.isNaN(d.valueOf()) || d.getTime() > now.getTime()) {
    return now.toISOString();
  }
  return d.toISOString();
}

function inferDateFromUrlOrText(url: string, text: string): string {
  // Check YYYY/MM/DD or YYYY-MM-DD in URL
  const ymd = url.match(/\/(202\d)[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])\b/);
  if (ymd) {
    return clampToNow(new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T00:00:00Z`));
  }
  // Check YYYY/MM in URL (e.g. HBR)
  const ym = url.match(/\/(202\d)\/(0[1-9]|1[0-2])\//);
  if (ym) {
    return clampToNow(new Date(`${ym[1]}-${ym[2]}-01T00:00:00Z`));
  }
  // Check "21 Dec" prefix (e.g. Brisbane Bullets)
  const dMon = text.match(/^(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
  if (dMon) {
    const now = new Date();
    const candidate = new Date(`${dMon[1]} ${dMon[2]} ${now.getUTCFullYear()} UTC`);
    if (!Number.isNaN(candidate.valueOf())) {
      if (candidate.getTime() > now.getTime() + 86_400_000) {
        candidate.setUTCFullYear(now.getUTCFullYear() - 1);
      }
      return clampToNow(candidate);
    }
  }
  return new Date().toISOString();
}

async function fetchPageHtml(
  targetUrl: string,
  fetchMode: "browser" | "http",
  browser: Browser
): Promise<{ html: string; finalUrl: string }> {
  if (fetchMode === "http") {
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
    return { html: await res.text(), finalUrl: res.url || targetUrl };
  }

  const context = await browser.newContext({
    userAgent: DEFAULT_UA,
    viewport: { width: 1440, height: 900 },
    locale: "en-AU",
  });
  const page = await context.newPage();
  try {
    const resp = await page.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: 35_000,
    });
    if (resp && resp.status() >= 400) {
      throw new Error(`HTTP ${resp.status()} loading ${targetUrl}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    return { html: await page.content(), finalUrl: page.url() || targetUrl };
  } finally {
    await context.close();
  }
}

export function extractLinkListFromHtml(
  html: string,
  baseUrl: string,
  config: LinkListShimConfig
): RawShimItem[] {
  const { document } = parseHTML(html);
  const seen = new Set<string>();
  const items: RawShimItem[] = [];
  const minLen = config.minTitleLength ?? 14;
  const maxItems = config.maxItems ?? 25;

  for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
    if (items.length >= maxItems) break;

    const rawHref = (anchor.getAttribute("href") || "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) {
      continue;
    }

    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;

    if (config.stripQueryParams) {
      resolved.search = "";
    }
    resolved.hash = "";
    const canonicalUrl = resolved.toString();
    const matchTarget = `${resolved.pathname}${resolved.search}`;

    if (!config.linkPattern.test(matchTarget) && !config.linkPattern.test(canonicalUrl)) {
      continue;
    }
    if (
      config.excludePattern &&
      (config.excludePattern.test(matchTarget) || config.excludePattern.test(canonicalUrl))
    ) {
      continue;
    }
    if (seen.has(canonicalUrl)) continue;

    // Prefer heading inside anchor or parent card; fallback to anchor text (stripping <style>/<script>)
    const card =
      anchor.closest("article") ||
      anchor.closest("li") ||
      anchor.parentElement ||
      anchor;

    const anchorHeading = anchor.querySelector("h1, h2, h3, h4");
    const anchorOwnText = (anchorHeading?.textContent || anchor.textContent || "")
      .replace(/@media[\s\S]*?\}\s*\}/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const cardHeading =
      anchorOwnText.length < minLen && card !== anchor
        ? card.querySelector("h1, h2, h3, h4")
        : null;

    let rawTitle = (cardHeading?.textContent || anchorOwnText)
      .replace(/@media[\s\S]*?\}\s*\}/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    rawTitle = dedupeDoubledTitle(rawTitle);
    const publishedAt = (() => {
      const timeEl = card.querySelector("time");
      const dt = timeEl?.getAttribute("datetime");
      if (dt) {
        const d = new Date(dt);
        if (!Number.isNaN(d.valueOf())) return clampToNow(d);
      }
      return inferDateFromUrlOrText(canonicalUrl, rawTitle);
    })();

    if (config.cleanTitle) {
      rawTitle = config.cleanTitle(rawTitle, canonicalUrl).replace(/\s+/g, " ").trim();
    }
    if (rawTitle.length < minLen || rawTitle.length > 220) continue;

    const imgEl = anchor.querySelector("img") || card.querySelector("img");
    let sourceImageUrl: string | undefined;
    const rawImg = imgEl?.getAttribute("src") || imgEl?.getAttribute("data-src");
    if (rawImg && !rawImg.startsWith("data:")) {
      try {
        sourceImageUrl = new URL(rawImg, baseUrl).toString();
      } catch {
        // ignore invalid image URL
      }
    }

    const summaryEl = card.querySelector("p");
    const summaryText = dedupeDoubledTitle(
      (summaryEl?.textContent || "").replace(/\s+/g, " ").trim()
    );
    const summaryRaw =
      summaryText && summaryText !== rawTitle && summaryText.length >= 20
        ? summaryText.slice(0, 320)
        : undefined;

    seen.add(canonicalUrl);
    items.push({
      guid: `${config.id}:${resolved.pathname}`,
      canonicalUrl,
      title: rawTitle,
      author: config.author,
      publishedAt,
      summaryRaw,
      sourceImageUrl,
    });
  }

  return items;
}

export function createLinkListShim(config: LinkListShimConfig): SiteShim {
  return {
    id: config.id,
    name: config.name,
    matchDomains: config.matchDomains,
    matchUrlPattern: config.matchUrlPattern,

    async discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]> {
      const targetUrl = config.resolveListUrl ? config.resolveListUrl(siteUrl) : siteUrl;
      const { html, finalUrl } = await fetchPageHtml(
        targetUrl,
        config.fetchMode ?? "browser",
        browser
      );
      return extractLinkListFromHtml(html, finalUrl, config);
    },
  };
}

export interface NextDataShimConfig {
  id: string;
  name: string;
  matchDomains: string[];
  matchUrlPattern?: RegExp;
  author?: string;
  fetchMode?: "browser" | "http";
  resolveListUrl?: (siteUrl: string) => string;
  urlPattern: RegExp;
  maxItems?: number;
}

export function createNextDataShim(config: NextDataShimConfig): SiteShim {
  return {
    id: config.id,
    name: config.name,
    matchDomains: config.matchDomains,
    matchUrlPattern: config.matchUrlPattern,

    async discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]> {
      const targetUrl = config.resolveListUrl ? config.resolveListUrl(siteUrl) : siteUrl;
      const { html, finalUrl } = await fetchPageHtml(
        targetUrl,
        config.fetchMode ?? "http",
        browser
      );
      const { document } = parseHTML(html);
      const nextScript = document.querySelector("script#__NEXT_DATA__");
      if (!nextScript?.textContent) return [];

      let parsed: unknown;
      try {
        parsed = JSON.parse(nextScript.textContent);
      } catch {
        return [];
      }

      const items: RawShimItem[] = [];
      const seen = new Set<string>();
      const maxItems = config.maxItems ?? 25;

      const walk = (node: unknown, depth = 0) => {
        if (!node || typeof node !== "object" || depth > 14 || items.length >= maxItems) return;
        if (Array.isArray(node)) {
          for (const entry of node) walk(entry, depth + 1);
          return;
        }
        const obj = node as Record<string, unknown>;
        const rawUrl = String(obj.permalink || obj.url || "");
        const title = String(obj.title || obj.headline || "").trim();
        if (rawUrl && title && config.urlPattern.test(rawUrl)) {
          try {
            const resolved = new URL(rawUrl, finalUrl);
            resolved.hash = "";
            const canonicalUrl = resolved.toString();
            if (!seen.has(canonicalUrl)) {
              seen.add(canonicalUrl);
              const rawDate = String(obj.date || obj.publishedAt || obj.timestamp || "");
              const publishedAt = rawDate ? clampToNow(new Date(rawDate)) : new Date().toISOString();
              const feat = obj.featuredImage as Record<string, unknown> | undefined;
              const imgUrl =
                typeof feat?.url === "string"
                  ? feat.url
                  : typeof obj.thumbnail === "string"
                    ? obj.thumbnail
                    : undefined;
              const summaryRaw =
                typeof obj.excerpt === "string"
                  ? obj.excerpt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
                  : typeof obj.description === "string"
                    ? obj.description.trim()
                    : undefined;

              items.push({
                guid: `${config.id}:${resolved.pathname}`,
                canonicalUrl,
                title,
                author: config.author,
                publishedAt,
                summaryRaw,
                sourceImageUrl: imgUrl,
              });
              return;
            }
          } catch {
            // ignore invalid URL
          }
        }
        for (const v of Object.values(obj)) walk(v, depth + 1);
      };

      walk(parsed);
      return items;
    },
  };
}
