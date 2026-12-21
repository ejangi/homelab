import type { Browser } from "playwright";
import type { RawShimItem, SiteShim } from "./types.js";

export const theIconicShim: SiteShim = {
  id: "theiconic-catalog",
  name: "THE ICONIC Catalogue",
  matchDomains: ["www.theiconic.com.au", "theiconic.com.au"],

  async discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]> {
    const context = await browser.newContext({
      userAgent: process.env.USER_AGENT || "Mozilla/5.0 (compatible; BroadsheetBot/1.0)",
    });
    const page = await context.newPage();
    const seen = new Map<string, RawShimItem>();

    try {
      const base = new URL(siteUrl);
      for (let pageNum = 1; pageNum <= 5; pageNum++) {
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
