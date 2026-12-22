import type { Browser } from "playwright";
import type { RawShimItem, SiteShim } from "./types.js";
import {
  buildFlexibleTermRegex,
  escapeRegExp,
  parseCsvParam,
  splitBroadsheetParams,
} from "./url-params.js";

export const theIconicShim: SiteShim = {
  id: "theiconic-catalog",
  name: "THE ICONIC Catalogue",
  matchDomains: ["www.theiconic.com.au", "theiconic.com.au"],

  async discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]> {
    const { cleanUrl, params } = splitBroadsheetParams(siteUrl);
    const brandFilters = parseCsvParam(params.bs_brand).map(
      (b) => new RegExp(`\\b${escapeRegExp(b)}\\b`, "i")
    );
    const genderFilters = new Set(
      parseCsvParam(params.bs_gender).map((g) => g.toLowerCase())
    );
    const matchFilters = parseCsvParam(params.bs_match).map(buildFlexibleTermRegex);
    const excludeFilters = parseCsvParam(params.bs_exclude).map(buildFlexibleTermRegex);
    const requestedPages = Number.parseInt(params.bs_pages || "5", 10);
    const maxPages = Number.isFinite(requestedPages)
      ? Math.min(Math.max(requestedPages, 1), 20)
      : 5;

    const context = await browser.newContext({
      userAgent: process.env.USER_AGENT || "Broadsheet/1.0 (Feed Reader)",
    });
    const page = await context.newPage();
    const seen = new Map<string, RawShimItem>();

    try {
      const base = new URL(cleanUrl);
      for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
        const target = new URL(base.toString());
        target.searchParams.set("page", String(pageNum));
        const response = await page.goto(target.toString(), {
          waitUntil: "networkidle",
          timeout: 45_000,
        });
        if (!response || !response.ok()) {
          if (pageNum === 1) {
            throw new Error(`THE ICONIC returned HTTP ${response?.status() ?? "unknown"}`);
          }
          break;
        }

        const result = await page.evaluate(() => {
          const catalog = document.querySelector("#catalogProductsList");
          if (!catalog) return { products: [], next: false };

          let metadata: Record<
            string,
            {
              name?: string;
              brand?: string;
              category?: string;
              gender?: string;
              price?: { final?: number };
            }
          > | null = null;

          for (const script of Array.from(document.scripts)) {
            const text = script.textContent || "";
            for (const match of text.matchAll(/dl\.push\((\{[^\n]+\})\);/g)) {
              try {
                const data = JSON.parse(match[1]);
                if (data.event === "ti.data.products" && data.eventData?.list === "catalog") {
                  metadata = data.products;
                }
              } catch {
                // ignore
              }
            }
          }

          const found: Array<{
            id: string;
            title: string;
            brand: string;
            category: string;
            gender: string;
            price: string;
            url: string;
            imageUrl: string;
          }> = [];

          for (const tile of Array.from(
            document.querySelectorAll("#catalogProductsList [data-ti-track-product]")
          )) {
            const id = tile.getAttribute("data-ti-track-product");
            if (!id) continue;
            const product = metadata?.[id];
            const link = tile.querySelector<HTMLAnchorElement>("a.product-image-link");
            const image = tile.querySelector<HTMLImageElement>(".image-frame img");
            const title =
              product?.name ||
              tile.querySelector(".name")?.textContent?.trim() ||
              link?.getAttribute("title") ||
              "";
            if (!link?.href || !title) continue;

            const priceVal = product?.price?.final;
            const price =
              priceVal !== undefined && Number.isFinite(Number(priceVal))
                ? `A$${Number(priceVal).toFixed(2)} AUD`
                : "";
            const rawImg = decodeURIComponent(
              image?.getAttribute("data-src") || image?.src || ""
            );
            const imageUrl =
              rawImg.match(/https:\/\/static\.theiconic\.com\.au\/p\/[^?]+/)?.[0] || rawImg;

            found.push({
              id,
              title,
              brand: product?.brand || "THE ICONIC",
              category: product?.category || "",
              gender: product?.gender || "",
              price,
              url: link.href,
              imageUrl,
            });
          }

          const currentPage = Number(new URL(location.href).searchParams.get("page") || "1");
          const next = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]")).some(
            (a) => {
              try {
                const u = new URL(a.href);
                return (
                  u.pathname === location.pathname &&
                  Number(u.searchParams.get("page")) === currentPage + 1
                );
              } catch {
                return false;
              }
            }
          );

          return { products: found, next };
        });

        for (const p of result.products) {
          if (seen.has(p.id)) continue;
          if (brandFilters.length > 0 && !brandFilters.some((re) => re.test(p.brand))) {
            continue;
          }
          if (genderFilters.size > 0 && !genderFilters.has(p.gender.toLowerCase())) {
            continue;
          }
          const haystack = `${p.category} ${p.title}`;
          if (matchFilters.length > 0 && !matchFilters.some((re) => re.test(haystack))) {
            continue;
          }
          if (excludeFilters.length > 0 && excludeFilters.some((re) => re.test(haystack))) {
            continue;
          }
          seen.set(p.id, {
            guid: `theiconic:${p.id}`,
            canonicalUrl: p.url,
            title: p.title,
            author: p.brand,
            publishedAt: new Date().toISOString(),
            summaryRaw: [p.brand, p.price].filter(Boolean).join(" — "),
            sourceImageUrl: p.imageUrl || undefined,
          });
        }

        if (!result.next) break;
      }
    } finally {
      await context.close();
    }

    return Array.from(seen.values());
  },
};
