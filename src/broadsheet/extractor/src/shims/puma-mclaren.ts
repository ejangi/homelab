import type { Browser } from "playwright";
import type { ExtractedArticle, RawShimItem, SiteShim } from "./types.js";

function decodeHtml(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    copy: "©",
    gt: ">",
    hellip: "…",
    lsquo: "‘",
    lt: "<",
    mdash: "—",
    nbsp: " ",
    ndash: "–",
    quot: '"',
    reg: "®",
    rsquo: "’",
    trade: "™",
  };
  return String(value).replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (match, entity: string) => {
      const key = entity.toLowerCase();
      if (key.startsWith("#x")) {
        return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
      }
      if (key.startsWith("#")) {
        return String.fromCodePoint(Number.parseInt(key.slice(1), 10));
      }
      return named[key] ?? match;
    }
  );
}

function textFromHtml(value: string): string {
  return decodeHtml(
    String(value)
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?\s*>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function queryParam(url: string, name: string): string {
  try {
    return new URL(url).searchParams.get(name)?.trim() ?? "";
  } catch {
    return "";
  }
}

interface JsonLdProduct {
  "@type"?: string;
  url?: string;
  name?: string;
  description?: string;
  offers?: { price?: string | number } | Array<{ price?: string | number }>;
  image?: string | string[];
}

function extractItemList(html: string): Array<{ item?: JsonLdProduct } & JsonLdProduct> | null {
  for (const match of html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed?.["@type"] === "ItemList" && Array.isArray(parsed.itemListElement)) {
        return parsed.itemListElement;
      }
      if (
        parsed?.["@type"] === "CollectionPage" &&
        Array.isArray(parsed.mainEntity?.itemListElement)
      ) {
        return parsed.mainEntity.itemListElement;
      }
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }
  return null;
}

export const pumaMclarenShim: SiteShim = {
  id: "puma-mclaren",
  name: "PUMA AU Catalogue (McLaren Racing)",
  matchDomains: ["au.puma.com"],

  async discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]> {
    const seen = new Set<string>();
    const items: RawShimItem[] = [];
    const baseUrl = new URL(siteUrl);
    const context = await browser.newContext({
      userAgent: process.env.USER_AGENT || "Mozilla/5.0 (compatible; BroadsheetBot/1.0)",
    });
    const page = await context.newPage();

    try {
      for (let pageNum = 1; pageNum <= 5; pageNum++) {
        const target = new URL(baseUrl.toString());
        if (pageNum > 1) {
          target.searchParams.set("page", String(pageNum));
        }
        const resp = await page.goto(target.toString(), {
          waitUntil: "domcontentloaded",
          timeout: 30_000,
        });
        if (!resp || !resp.ok()) {
          if (pageNum === 1) {
            throw new Error(`PUMA catalogue returned HTTP ${resp?.status() ?? "unknown"}`);
          }
          break;
        }
        const html = await page.content();
        const listItems = extractItemList(html);
        if (!listItems) break;

        for (const entry of listItems) {
          const item = entry?.item ?? entry;
          if (!item || item["@type"] !== "Product") continue;

          const rawUrl = decodeHtml(String(item.url ?? "").trim());
          const title = textFromHtml(item.name ?? "");
          const rawPrice = Array.isArray(item.offers)
            ? item.offers[0]?.price
            : item.offers?.price;
          const priceNumber = Number(rawPrice);
          const rawImage = Array.isArray(item.image) ? item.image[0] : item.image;
          const imageUrl = String(rawImage ?? "").trim();
          if (!rawUrl || !title || !imageUrl) continue;

          const productUrl = /^https?:\/\//i.test(rawUrl)
            ? rawUrl
            : `${baseUrl.origin}${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`;
          const path = productUrl.split("?")[0].split("#")[0];
          const masterId = (
            path.match(/\/pd\/[^/]+\/([^/]+?)(?:\.html)?$/i)?.[1] ??
            imageUrl.match(/\/global\/([^/]+)\//i)?.[1] ??
            ""
          ).trim();
          const color = (
            queryParam(productUrl, "swatch") ||
            queryParam(productUrl, `dwvar_${masterId}_color`) ||
            imageUrl.match(new RegExp(`/global/${masterId}/([^/]+)/`, "i"))?.[1] ||
            "default"
          ).trim();
          const productId = masterId ? `${masterId}_${color}` : productUrl;
          if (seen.has(productId)) continue;
          seen.add(productId);

          const priceText = Number.isFinite(priceNumber)
            ? `A$${priceNumber.toFixed(2)} AUD`
            : "";

          items.push({
            guid: `puma:${productId}`,
            canonicalUrl: productUrl,
            title,
            author: "PUMA Australia",
            publishedAt: new Date().toISOString(),
            summaryRaw: priceText ? `${title} — ${priceText}` : title,
            sourceImageUrl: imageUrl,
          });
        }

        if (!/<link\b[^>]*\brel=["']next["'][^>]*>/i.test(html)) {
          break;
        }
      }
    } finally {
      await context.close();
    }

    return items;
  },

  async extractArticle(articleUrl: string, browser: Browser): Promise<ExtractedArticle> {
    const context = await browser.newContext({
      userAgent: process.env.USER_AGENT || "Mozilla/5.0 (compatible; BroadsheetBot/1.0)",
    });
    const page = await context.newPage();

    try {
      const resp = await page.goto(articleUrl, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      if (!resp || !resp.ok()) {
        throw new Error(`PUMA product page returned HTTP ${resp?.status() ?? "unknown"}`);
      }
      const html = await page.content();
      let structured: JsonLdProduct | undefined;
      for (const match of html.matchAll(
        /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
      )) {
        try {
          const candidate = JSON.parse(match[1].trim());
          if (candidate?.["@type"] === "Product") {
            structured = candidate;
            break;
          }
        } catch {
          // ignore
        }
      }

      const title = textFromHtml(structured?.name ?? (await page.title()));
      const description = textFromHtml(structured?.description ?? "");
      const rawPrice = Array.isArray(structured?.offers)
        ? structured?.offers[0]?.price
        : structured?.offers?.price;
      const priceText =
        rawPrice !== undefined && Number.isFinite(Number(rawPrice))
          ? `A$${Number(rawPrice).toFixed(2)} AUD`
          : null;
      const images: string[] = [];
      if (Array.isArray(structured?.image)) {
        images.push(...structured.image.filter((u): u is string => typeof u === "string"));
      } else if (typeof structured?.image === "string") {
        images.push(structured.image);
      }

      const contentText = [priceText ? `Price: ${priceText}` : "", description]
        .filter(Boolean)
        .join("\n\n");
      const contentHtml = [
        priceText ? `<p><strong>Price:</strong> ${priceText}</p>` : "",
        description ? `<p>${description}</p>` : "",
        `<p><a href="${articleUrl}" target="_blank" rel="noopener noreferrer">View product on PUMA</a></p>`,
      ]
        .filter(Boolean)
        .join("\n");

      const wordCount = contentText.split(/\s+/).filter(Boolean).length;
      return {
        title,
        author: "PUMA Australia",
        publishedAt: new Date().toISOString(),
        contentHtml,
        contentText,
        wordCount,
        isPaywalled: false,
        imageCandidates: images,
      };
    } finally {
      await context.close();
    }
  },
};
