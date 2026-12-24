import type { Browser } from "playwright";
import type { ExtractedArticle, RawShimItem, SiteShim } from "./types.js";
import {
  buildFlexibleTermRegex,
  parseCsvParam,
  splitBroadsheetParams,
} from "./url-params.js";

const NIKE_UA =
  process.env.NIKE_USER_AGENT ||
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

interface NikeProduct {
  groupKey?: string;
  productCode?: string;
  globalProductId?: string;
  internalPid?: string;
  productType?: string;
  copy?: {
    title?: string;
    subTitle?: string;
  };
  displayColors?: {
    colorDescription?: string;
  };
  prices?: {
    currency?: string;
    currentPrice?: number;
    initialPrice?: number;
    discountPercentage?: number;
  };
  colorwayImages?: {
    squarishURL?: string;
    portraitURL?: string;
  };
  pdpUrl?: {
    url?: string;
    path?: string;
  };
  featuredAttributes?: string[];
  badgeAttribute?: string | null;
  badgeLabel?: string | null;
}

interface NikeProductGrouping {
  cardType?: string;
  products?: NikeProduct[];
}

interface NikeWallState {
  productGroupings?: NikeProductGrouping[];
  pageData?: {
    next?: string | null;
    totalPages?: number;
    totalResources?: number;
  };
}

interface NikeProductWallApiResponse {
  productGroupings?: NikeProductGrouping[];
  pages?: {
    next?: string | null;
  };
  wall?: NikeWallState;
}

function formatPrice(amount: number | undefined, currency: string | undefined): string {
  if (amount === undefined || !Number.isFinite(Number(amount))) return "";
  const val = Number(amount);
  const formatted = Number.isInteger(val) ? String(val) : val.toFixed(2);
  const code = (currency || "").toUpperCase();
  const symbols: Record<string, string> = {
    AUD: "A$",
    USD: "$",
    GBP: "£",
    EUR: "€",
    NZD: "NZ$",
    CAD: "CA$",
  };
  const symbol = symbols[code];
  if (symbol) {
    return code ? `${symbol}${formatted} ${code}` : `${symbol}${formatted}`;
  }
  return code ? `${code} ${formatted}` : formatted;
}

function formatPriceSummary(prices: NikeProduct["prices"]): string {
  if (!prices || prices.currentPrice === undefined) return "";
  const current = Number(prices.currentPrice);
  const initial = Number(prices.initialPrice);
  const currentText = formatPrice(current, prices.currency);
  if (!currentText) return "";

  const isDiscounted =
    (typeof prices.discountPercentage === "number" && prices.discountPercentage > 0) ||
    (Number.isFinite(initial) && initial > current);
  if (isDiscounted && Number.isFinite(initial) && initial > current) {
    const pct =
      typeof prices.discountPercentage === "number" && prices.discountPercentage > 0
        ? Math.round(prices.discountPercentage)
        : Math.round(((initial - current) / initial) * 100);
    const initialText = formatPrice(initial, prices.currency);
    return `${currentText} (${pct}% off, was ${initialText})`;
  }
  return currentText;
}

function parseNextDataWall(html: string): NikeWallState | null {
  const match = html.match(
    /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    const wall = parsed?.props?.pageProps?.initialState?.Wall;
    if (wall && typeof wall === "object") {
      return wall as NikeWallState;
    }
  } catch {
    // ignore malformed __NEXT_DATA__
  }
  return null;
}

async function fetchNikeText(url: string, accept: string, timeoutMs = 20_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": NIKE_UA,
        Accept: accept,
        "Accept-Language": "en-AU,en;q=0.9",
      },
    });
    if (!resp.ok) {
      throw new Error(`Nike returned HTTP ${resp.status} for ${url}`);
    }
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseBooleanParam(value: string | undefined): boolean {
  if (!value) return false;
  const lower = value.trim().toLowerCase();
  return lower === "1" || lower === "true" || lower === "yes";
}

function parseNumericParam(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export const nikeCatalogShim: SiteShim = {
  id: "nike-catalog",
  name: "Nike Catalogue",
  matchDomains: ["www.nike.com", "nike.com"],
  matchUrlPattern: /^https?:\/\/(?:www\.)?nike\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?w(?:\/|\?|$)/i,

  async discoverItems(siteUrl: string, _browser: Browser): Promise<RawShimItem[]> {
    const { cleanUrl, params } = splitBroadsheetParams(siteUrl);
    const base = new URL(cleanUrl);

    const matchFilters = parseCsvParam(params.bs_match).map(buildFlexibleTermRegex);
    const excludeFilters = parseCsvParam(params.bs_exclude).map(buildFlexibleTermRegex);
    const badgeFilters = parseCsvParam(params.bs_badge).map(buildFlexibleTermRegex);
    const onSaleOnly = parseBooleanParam(params.bs_on_sale);
    const minPrice = parseNumericParam(params.bs_min_price);
    const maxPrice = parseNumericParam(params.bs_max_price);
    const primaryOnly = (params.bs_colorways || "all").trim().toLowerCase() === "primary";

    const requestedPages = Number.parseInt(params.bs_pages || "1", 10);
    const maxPages = Number.isFinite(requestedPages)
      ? Math.min(Math.max(requestedPages, 1), 5)
      : 1;

    const html = await fetchNikeText(
      cleanUrl,
      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    );
    const wall = parseNextDataWall(html);
    if (!wall) {
      throw new Error("Nike page did not contain __NEXT_DATA__ Wall state");
    }

    const allGroupings: NikeProductGrouping[] = [
      ...(Array.isArray(wall.productGroupings) ? wall.productGroupings : []),
    ];

    let nextEndpoint = wall.pageData?.next || null;
    for (let pageNum = 2; pageNum <= maxPages && nextEndpoint; pageNum++) {
      try {
        const nextUrl = /^https?:\/\//i.test(nextEndpoint)
          ? nextEndpoint
          : `https://api.nike.com${nextEndpoint.startsWith("/") ? "" : "/"}${nextEndpoint}`;
        const rawJson = await fetchNikeText(nextUrl, "application/json,text/plain,*/*");
        const parsed = JSON.parse(rawJson) as NikeProductWallApiResponse;
        const pageGroupings = parsed.productGroupings ?? parsed.wall?.productGroupings;
        if (!Array.isArray(pageGroupings) || pageGroupings.length === 0) {
          break;
        }
        allGroupings.push(...pageGroupings);
        nextEndpoint = parsed.pages?.next ?? parsed.wall?.pageData?.next ?? null;
      } catch {
        // Return already-discovered items if subsequent pagination fails
        break;
      }
    }

    const seen = new Map<string, RawShimItem>();
    const nowIso = new Date().toISOString();

    for (const grouping of allGroupings) {
      const products = Array.isArray(grouping.products) ? grouping.products : [];
      const toInspect = primaryOnly ? products.slice(0, 1) : products;

      for (const product of toInspect) {
        const title = (product.copy?.title || "").trim();
        const subTitle = (product.copy?.subTitle || "").trim();
        const color = (product.displayColors?.colorDescription || "").trim();
        const badge = (product.badgeLabel || "").trim();
        const rawUrl = (product.pdpUrl?.url || product.pdpUrl?.path || "").trim();
        if (!title || !rawUrl) continue;

        let canonicalUrl: string;
        try {
          canonicalUrl = new URL(rawUrl, base.origin).toString();
        } catch {
          continue;
        }

        const stableId = (
          product.productCode ||
          product.globalProductId ||
          product.internalPid ||
          canonicalUrl
        ).trim();
        const guid = `nike:${stableId}`;
        if (seen.has(guid)) continue;

        const currentPrice = product.prices?.currentPrice;
        const initialPrice = product.prices?.initialPrice;
        const discountPct = product.prices?.discountPercentage ?? 0;
        const isDiscounted =
          discountPct > 0 ||
          (currentPrice !== undefined &&
            initialPrice !== undefined &&
            Number(initialPrice) > Number(currentPrice));

        if (onSaleOnly && !isDiscounted) continue;
        if (
          minPrice !== null &&
          (currentPrice === undefined || Number(currentPrice) < minPrice)
        ) {
          continue;
        }
        if (
          maxPrice !== null &&
          (currentPrice === undefined || Number(currentPrice) > maxPrice)
        ) {
          continue;
        }

        const haystack = [title, subTitle, color, badge, product.productCode || ""]
          .filter(Boolean)
          .join(" ");
        if (matchFilters.length > 0 && !matchFilters.some((re) => re.test(haystack))) {
          continue;
        }
        if (excludeFilters.length > 0 && excludeFilters.some((re) => re.test(haystack))) {
          continue;
        }
        if (badgeFilters.length > 0) {
          const badgeHaystack = [
            badge,
            product.badgeAttribute || "",
            ...(product.featuredAttributes || []),
          ]
            .filter(Boolean)
            .join(" ");
          if (!badgeFilters.some((re) => re.test(badgeHaystack))) {
            continue;
          }
        }

        const priceText = formatPriceSummary(product.prices);
        const summaryParts = [subTitle, priceText, color, badge].filter(Boolean);
        const imageUrl = (
          product.colorwayImages?.squarishURL ||
          product.colorwayImages?.portraitURL ||
          ""
        ).trim();

        seen.set(guid, {
          guid,
          canonicalUrl,
          title,
          author: "Nike",
          publishedAt: nowIso,
          summaryRaw: summaryParts.join(" — ") || undefined,
          sourceImageUrl: imageUrl || undefined,
        });
      }
    }

    return Array.from(seen.values());
  },

  async extractArticle(articleUrl: string, _browser: Browser): Promise<ExtractedArticle> {
    const html = await fetchNikeText(
      articleUrl,
      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    );

    let title = "";
    let description = "";
    let priceText = "";
    const images: string[] = [];

    for (const match of html.matchAll(
      /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
    )) {
      try {
        const parsed = JSON.parse(match[1].trim());
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        for (const entry of entries) {
          if (entry?.["@type"] !== "Product") continue;
          if (!title && typeof entry.name === "string") title = entry.name.trim();
          if (!description && typeof entry.description === "string") {
            description = entry.description.trim();
          }
          const offers = Array.isArray(entry.offers) ? entry.offers[0] : entry.offers;
          if (!priceText && offers?.price !== undefined) {
            priceText = formatPrice(Number(offers.price), offers.priceCurrency);
          }
          if (Array.isArray(entry.image)) {
            for (const img of entry.image) {
              if (typeof img === "string" && img.trim()) images.push(img.trim());
            }
          } else if (typeof entry.image === "string" && entry.image.trim()) {
            images.push(entry.image.trim());
          }
        }
      } catch {
        // ignore malformed JSON-LD
      }
    }

    if (!title) {
      const ogTitle = html.match(
        /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
      );
      const docTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      title = decodeBasicEntities((ogTitle?.[1] || docTitle?.[1] || articleUrl).trim());
    }
    if (!description) {
      const ogDesc = html.match(
        /<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']/i
      );
      if (ogDesc?.[1]) description = decodeBasicEntities(ogDesc[1].trim());
    }
    if (images.length === 0) {
      const ogImg = html.match(
        /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
      );
      if (ogImg?.[1]) images.push(decodeBasicEntities(ogImg[1].trim()));
    }

    const contentText = [priceText ? `Price: ${priceText}` : "", description]
      .filter(Boolean)
      .join("\n\n");
    const contentHtml = [
      priceText ? `<p><strong>Price:</strong> ${escapeHtml(priceText)}</p>` : "",
      description ? `<p>${escapeHtml(description)}</p>` : "",
      `<p><a href="${escapeHtml(articleUrl)}" target="_blank" rel="noopener noreferrer">View product on Nike</a></p>`,
    ]
      .filter(Boolean)
      .join("\n");

    const wordCount = contentText.split(/\s+/).filter(Boolean).length;

    return {
      title,
      author: "Nike",
      publishedAt: new Date().toISOString(),
      contentHtml,
      contentText,
      wordCount,
      isPaywalled: false,
      imageCandidates: Array.from(new Set(images)),
    };
  },
};
