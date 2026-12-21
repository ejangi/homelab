import { Readability } from "@mozilla/readability";
import Defuddle from "defuddle";
import { parseHTML } from "linkedom";
import type { Browser } from "playwright";
import type { ExtractedArticle } from "./shims/types.js";

const DEFAULT_UA =
  process.env.USER_AGENT || "Mozilla/5.0 (compatible; BroadsheetBot/1.0)";
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || "15000");

function resolveUrl(raw: string | null | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:")) return null;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

function pickBestFromSrcset(srcset: string | null | undefined, baseUrl: string): string | null {
  if (!srcset) return null;
  let bestUrl: string | null = null;
  let bestScore = -1;
  for (const part of srcset.split(",")) {
    const tokens = part.trim().split(/\s+/);
    if (tokens.length === 0 || !tokens[0]) continue;
    const url = resolveUrl(tokens[0], baseUrl);
    if (!url) continue;
    const descriptor = tokens[1] || "1x";
    let score = 1;
    if (descriptor.endsWith("w")) {
      score = Number.parseFloat(descriptor.slice(0, -1)) || 1;
    } else if (descriptor.endsWith("x")) {
      score = (Number.parseFloat(descriptor.slice(0, -1)) || 1) * 1000;
    }
    if (score > bestScore) {
      bestScore = score;
      bestUrl = url;
    }
  }
  return bestUrl;
}

function collectJsonLdInfo(document: Document, baseUrl: string): {
  isAccessibleForFreeFalse: boolean;
  images: string[];
  author?: string;
  publishedAt?: string;
} {
  let isAccessibleForFreeFalse = false;
  const images: string[] = [];
  let author: string | undefined;
  let publishedAt: string | undefined;

  const addImage = (img: unknown) => {
    if (!img) return;
    if (typeof img === "string") {
      const resolved = resolveUrl(img, baseUrl);
      if (resolved) images.push(resolved);
      return;
    }
    if (Array.isArray(img)) {
      const objects = img
        .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
        .sort((a, b) => Number(b.width || 0) - Number(a.width || 0));
      for (const o of objects) {
        if (typeof o.url === "string") {
          const resolved = resolveUrl(o.url, baseUrl);
          if (resolved) images.push(resolved);
        }
      }
      for (const s of img.filter((x): x is string => typeof x === "string")) {
        const resolved = resolveUrl(s, baseUrl);
        if (resolved) images.push(resolved);
      }
      return;
    }
    if (typeof img === "object" && img !== null) {
      const obj = img as Record<string, unknown>;
      if (typeof obj.url === "string") {
        const resolved = resolveUrl(obj.url, baseUrl);
        if (resolved) images.push(resolved);
      }
    }
  };

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (
      obj.isAccessibleForFree === false ||
      String(obj.isAccessibleForFree).toLowerCase() === "false"
    ) {
      isAccessibleForFreeFalse = true;
    }
    if (obj.image) addImage(obj.image);
    if (!publishedAt && typeof obj.datePublished === "string") {
      publishedAt = obj.datePublished;
    }
    if (!author && obj.author) {
      if (typeof obj.author === "string") {
        author = obj.author;
      } else if (Array.isArray(obj.author) && obj.author[0]?.name) {
        author = String(obj.author[0].name);
      } else if (typeof obj.author === "object" && obj.author !== null) {
        const name = (obj.author as Record<string, unknown>).name;
        if (typeof name === "string") author = name;
      }
    }
    if (obj["@graph"]) visit(obj["@graph"]);
  };

  for (const script of Array.from(
    document.querySelectorAll('script[type="application/ld+json"]')
  )) {
    try {
      visit(JSON.parse(script.textContent || ""));
    } catch {
      // ignore invalid JSON-LD
    }
  }

  return { isAccessibleForFreeFalse, images, author, publishedAt };
}

function collectImageCandidates(
  document: Document,
  contentHtml: string,
  baseUrl: string,
  jsonLdImages: string[]
): string[] {
  const ordered: string[] = [];
  const push = (url: string | null) => {
    if (url && !ordered.includes(url)) ordered.push(url);
  };

  // Tier 1: Page Metadata
  const metaSelectors = [
    'meta[property="og:image:secure_url"]',
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
    'meta[property="twitter:image"]',
  ];
  for (const sel of metaSelectors) {
    const content = document.querySelector(sel)?.getAttribute("content");
    push(resolveUrl(content, baseUrl));
  }
  for (const img of jsonLdImages) push(img);

  // Tier 3: Body HTML images (<picture><source srcset>, <img srcset/src>)
  if (contentHtml) {
    const { document: bodyDoc } = parseHTML(`<div id="root">${contentHtml}</div>`);
    for (const pic of Array.from(bodyDoc.querySelectorAll("picture"))) {
      for (const source of Array.from(pic.querySelectorAll("source"))) {
        push(pickBestFromSrcset(source.getAttribute("srcset"), baseUrl));
      }
    }
    for (const img of Array.from(bodyDoc.querySelectorAll("img"))) {
      push(pickBestFromSrcset(img.getAttribute("srcset"), baseUrl));
      push(resolveUrl(img.getAttribute("data-src") || img.getAttribute("src"), baseUrl));
    }
  }

  return ordered;
}

function stripDangerousHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

function htmlToPlainText(html: string): string {
  const { document } = parseHTML(`<div>${html}</div>`);
  return (document.textContent || "").replace(/\s+/g, " ").trim();
}

export async function fetchHtmlHttp(url: string): Promise<{
  status: number;
  finalUrl: string;
  contentType: string;
  html: string;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
      signal: controller.signal,
    });
    const html = await res.text();
    return {
      status: res.status,
      finalUrl: res.url || url,
      contentType: res.headers.get("content-type") || "",
      html,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchHtmlBrowser(
  url: string,
  browser: Browser
): Promise<{ status: number; finalUrl: string; html: string }> {
  const context = await browser.newContext({ userAgent: DEFAULT_UA });
  const page = await context.newPage();
  try {
    const resp = await page.goto(url, {
      waitUntil: "networkidle",
      timeout: Math.max(REQUEST_TIMEOUT_MS, 25_000),
    });
    const html = await page.content();
    return {
      status: resp?.status() ?? 200,
      finalUrl: page.url() || url,
      html,
    };
  } finally {
    await context.close();
  }
}

export function extractFromHtml(
  html: string,
  url: string,
  httpStatus: number,
  summaryHint?: string
): ExtractedArticle {
  const { document } = parseHTML(html);
  const jsonLd = collectJsonLdInfo(document, url);

  let title =
    document.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
    document.querySelector("h1")?.textContent?.trim() ||
    document.title?.trim() ||
    url;
  let author =
    document.querySelector('meta[name="author"]')?.getAttribute("content")?.trim() ||
    jsonLd.author;
  let publishedAt =
    document
      .querySelector('meta[property="article:published_time"]')
      ?.getAttribute("content")
      ?.trim() || jsonLd.publishedAt;
  let contentHtml = "";

  // Primary extractor: Defuddle
  try {
    const DefuddleCtor = (
      Defuddle as unknown as { default?: new (doc: Document, opts?: { url?: string }) => { parse: () => { content?: string; title?: string; author?: string; published?: string } } }
    ).default ?? (Defuddle as unknown as new (doc: Document, opts?: { url?: string }) => { parse: () => { content?: string; title?: string; author?: string; published?: string } });
    const defuddle = new DefuddleCtor(document as unknown as Document, { url });
    const parsed = defuddle.parse();
    if (parsed?.content && parsed.content.trim().length > 0) {
      contentHtml = parsed.content;
      if (parsed.title) title = parsed.title;
      if (parsed.author) author = parsed.author;
      if (parsed.published) publishedAt = parsed.published;
    }
  } catch {
    // fall through to Readability
  }

  // Fallback extractor: @mozilla/readability
  if (!contentHtml || htmlToPlainText(contentHtml).split(/\s+/).filter(Boolean).length < 40) {
    try {
      const { document: cloned } = parseHTML(html);
      const reader = new Readability(cloned as unknown as Document);
      const article = reader.parse();
      if (article?.content) {
        const readabilityWords = htmlToPlainText(article.content)
          .split(/\s+/)
          .filter(Boolean).length;
        const currentWords = htmlToPlainText(contentHtml)
          .split(/\s+/)
          .filter(Boolean).length;
        if (readabilityWords > currentWords) {
          contentHtml = article.content;
          if (article.title) title = article.title;
          if (article.byline) author = article.byline;
        }
      }
    } catch {
      // fall through to basic article/main fallback
    }
  }

  if (!contentHtml) {
    const fallbackEl =
      document.querySelector("article") ||
      document.querySelector("main") ||
      document.body;
    contentHtml = fallbackEl?.innerHTML || "";
  }

  contentHtml = stripDangerousHtml(contentHtml);
  const contentText = htmlToPlainText(contentHtml);
  const wordCount = contentText.split(/\s+/).filter(Boolean).length;

  // Paywall detection per Section 5.2
  const hasPaywallDom = Boolean(
    document.querySelector('.paywall, [data-testid="paywall"], #gateway-content')
  );
  const summaryTruncated = Boolean(
    summaryHint && /(\.\.\.|…)\s*$/.test(summaryHint.trim())
  );
  const isPaywalled =
    httpStatus === 401 ||
    httpStatus === 402 ||
    httpStatus === 403 ||
    jsonLd.isAccessibleForFreeFalse ||
    (hasPaywallDom && wordCount < 180 && (summaryTruncated || !summaryHint));

  const imageCandidates = collectImageCandidates(
    document,
    contentHtml,
    url,
    jsonLd.images
  );

  return {
    title,
    author: author || undefined,
    publishedAt: publishedAt || undefined,
    contentHtml,
    contentText,
    wordCount,
    isPaywalled,
    imageCandidates,
  };
}
