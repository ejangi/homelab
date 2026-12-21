import type { Browser } from "playwright";
import type { ExtractedArticle, RawShimItem, SiteShim } from "./types.js";

/**
 * Reference Playwright SiteShim for client-side rendered (JS-only) news/blog pages
 * that do not publish an RSS/Atom/JSON feed.
 *
 * Extracts articles from semantic `<article>` elements (or `[data-broadsheet-article]`)
 * after JavaScript hydration completes.
 */
export const jsArticleListShim: SiteShim = {
  id: "js-article-list",
  name: "Generic JS-Rendered Article List (Playwright Reference Shim)",
  matchDomains: ["js-fixture.local", "127.0.0.1", "localhost"],

  async discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]> {
    const context = await browser.newContext({
      userAgent: process.env.USER_AGENT || "Mozilla/5.0 (compatible; BroadsheetBot/1.0)",
    });
    const page = await context.newPage();

    try {
      const response = await page.goto(siteUrl, {
        waitUntil: "networkidle",
        timeout: 25_000,
      });
      if (!response || !response.ok()) {
        throw new Error(`Site returned HTTP ${response?.status() ?? "unknown"}`);
      }

      // Allow client-side frameworks a brief moment to hydrate article cards.
      await page
        .waitForSelector("[data-broadsheet-article], article a[href]", {
          timeout: 5_000,
        })
        .catch(() => {});

      const rawItems = await page.evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll("[data-broadsheet-article], article")
        );
        const results: Array<{
          guid: string;
          canonicalUrl: string;
          title: string;
          author?: string;
          publishedAt: string;
          summaryRaw?: string;
          sourceImageUrl?: string;
        }> = [];
        const seen = new Set<string>();

        for (const el of nodes) {
          const link =
            el.querySelector<HTMLAnchorElement>("a[data-article-link]") ||
            el.querySelector<HTMLAnchorElement>("h1 a[href], h2 a[href], h3 a[href]") ||
            el.querySelector<HTMLAnchorElement>("a[href]");
          if (!link?.href) continue;

          const canonicalUrl = new URL(link.href, location.href).toString();
          if (seen.has(canonicalUrl)) continue;
          seen.add(canonicalUrl);

          const title =
            el.querySelector("h1, h2, h3, [data-article-title]")?.textContent?.trim() ||
            link.textContent?.trim() ||
            "";
          if (!title) continue;

          const guid =
            el.getAttribute("data-guid") ||
            el.getAttribute("id") ||
            canonicalUrl;
          const author =
            el.querySelector("[data-author], .author, [rel='author']")?.textContent?.trim() ||
            undefined;
          const timeEl = el.querySelector<HTMLTimeElement>("time");
          const rawDate =
            timeEl?.getAttribute("datetime") ||
            el.getAttribute("data-published-at") ||
            timeEl?.textContent?.trim() ||
            "";
          const parsedDate = rawDate ? new Date(rawDate) : new Date();
          const publishedAt = Number.isNaN(parsedDate.valueOf())
            ? new Date().toISOString()
            : parsedDate.toISOString();
          const summaryRaw =
            el.querySelector("[data-summary], p")?.textContent?.trim() || undefined;
          const img = el.querySelector<HTMLImageElement>("img");
          const sourceImageUrl = img?.src
            ? new URL(img.src, location.href).toString()
            : undefined;

          results.push({
            guid,
            canonicalUrl,
            title,
            author,
            publishedAt,
            summaryRaw,
            sourceImageUrl,
          });
        }
        return results;
      });

      return rawItems;
    } finally {
      await context.close();
    }
  },

  async extractArticle(articleUrl: string, browser: Browser): Promise<ExtractedArticle> {
    const context = await browser.newContext({
      userAgent: process.env.USER_AGENT || "Mozilla/5.0 (compatible; BroadsheetBot/1.0)",
    });
    const page = await context.newPage();

    try {
      const response = await page.goto(articleUrl, {
        waitUntil: "networkidle",
        timeout: 25_000,
      });
      if (!response || !response.ok()) {
        throw new Error(`Article returned HTTP ${response?.status() ?? "unknown"}`);
      }

      await page
        .waitForSelector("article, main, [data-article-body]", { timeout: 5_000 })
        .catch(() => {});

      const extracted = await page.evaluate(() => {
        const container =
          document.querySelector("[data-article-body]") ||
          document.querySelector("article") ||
          document.querySelector("main") ||
          document.body;
        const title =
          document.querySelector("h1")?.textContent?.trim() ||
          document.title ||
          "Untitled";
        const author =
          document.querySelector("[data-author], .author, [rel='author']")?.textContent?.trim() ||
          undefined;
        const timeEl = document.querySelector<HTMLTimeElement>("time");
        const publishedAt = timeEl?.getAttribute("datetime") || undefined;

        const images: string[] = [];
        const ogImage = document
          .querySelector<HTMLMetaElement>('meta[property="og:image"]')
          ?.getAttribute("content");
        if (ogImage) images.push(new URL(ogImage, location.href).toString());
        for (const img of Array.from(container.querySelectorAll<HTMLImageElement>("img"))) {
          if (img.src) images.push(new URL(img.src, location.href).toString());
        }

        const contentHtml = container.innerHTML;
        const contentText = (container.textContent || "").replace(/\s+/g, " ").trim();
        return {
          title,
          author,
          publishedAt,
          contentHtml,
          contentText,
          imageCandidates: Array.from(new Set(images)),
        };
      });

      const wordCount = extracted.contentText.split(/\s+/).filter(Boolean).length;
      return {
        ...extracted,
        wordCount,
        isPaywalled: false,
      };
    } finally {
      await context.close();
    }
  },
};
