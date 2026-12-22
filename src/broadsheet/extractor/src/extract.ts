import { Readability } from "@mozilla/readability";
import Defuddle from "defuddle";
import { parseHTML } from "linkedom";
import type { Browser } from "playwright";
import type { ExtractedArticle } from "./shims/types.js";

const DEFAULT_UA =
  process.env.USER_AGENT || "Broadsheet/1.0 (Feed Reader)";
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || "15000");

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "ref_src",
  "ref_url",
  "spm",
  "si",
  "ocid",
  "cmpid",
  "ncid",
  "icid",
  "s_cid",
  "ns_mchannel",
  "ns_source",
  "ns_campaign",
]);

function resolveUrl(raw: string | null | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("javascript:")) return null;
  try {
    const u = new URL(trimmed, baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function stripTrackingParams(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const key of Array.from(u.searchParams.keys())) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        u.searchParams.delete(key);
      }
    }
    return u.toString();
  } catch {
    return rawUrl;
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

const PLACEHOLDER_IMG_RE =
  /(?:image[-_]?fallback|placeholder[-_.]|\/placeholder\/|skeleton|loading[-_]?img|blank\.gif|spacer\.gif|default[-_]?thumb)/i;

function isPlaceholderImg(src: string | null | undefined, cls?: string | null): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  if (trimmed.startsWith("data:image/svg+xml") || trimmed.startsWith("data:image/gif")) {
    return true;
  }
  if (PLACEHOLDER_IMG_RE.test(trimmed)) return true;
  if (cls && /\bfallback\b|\bplaceholder\b/i.test(cls) && /\.svg(?:\?|$)/i.test(trimmed)) {
    return true;
  }
  return false;
}

function stripPlaceholderImages(doc: Document) {
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = img.getAttribute("src") || "";
    const cls = img.getAttribute("class") || "";
    if (isPlaceholderImg(src, cls)) {
      img.remove();
    }
  }
}

function collectImageCandidates(
  document: Document,
  contentHtml: string,
  baseUrl: string,
  jsonLdImages: string[]
): string[] {
  const ordered: string[] = [];
  const push = (url: string | null) => {
    if (url && !isPlaceholderImg(url) && !ordered.includes(url)) ordered.push(url);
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
        push(
          pickBestFromSrcset(
            source.getAttribute("srcset") || source.getAttribute("srcSet"),
            baseUrl
          )
        );
      }
    }
    for (const img of Array.from(bodyDoc.querySelectorAll("img"))) {
      push(
        pickBestFromSrcset(
          img.getAttribute("srcset") || img.getAttribute("srcSet"),
          baseUrl
        )
      );
      push(resolveUrl(img.getAttribute("data-src") || img.getAttribute("src"), baseUrl));
    }
  }

  return ordered;
}

const JUNK_SELECTORS = [
  "script",
  "style",
  "noscript",
  "iframe",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "nav",
  "footer",
  "aside",
  "[role='navigation']",
  "[role='banner']",
  "[role='complementary']",
  "[role='contentinfo']",
  "[aria-hidden='true']",
  "[hidden]",
  "template",
  "#breaking-news",
  ".breaking-news",
  ".social",
  ".social-share",
  ".share-buttons",
  ".share-bar",
  "[class*='social-share' i]",
  "[class*='share-button' i]",
  "[class*='share-bar' i]",
  "[class*='share-link' i]",
  "[class*='newsletter' i]",
  "[class*='subscribe' i]",
  "[class*='related-articles' i]",
  "[class*='related-posts' i]",
  "[class*='recommended' i]",
  "[class*='promo' i]",
  "[class*='advert' i]",
  "[class*='ad-slot' i]",
  "[class*='ad-container' i]",
  "[class*='outbrain' i]",
  "[class*='taboola' i]",
  "#comments",
  ".comments",
  ".comment-section",
  ".breadcrumb",
  ".breadcrumbs",
  ".tags",
  ".author-bio",
  ".wp-block-post-author-biography",
  ".wp-block-post-terms",
  ".wp-block-gearpatrol-post-authors",
  "#h-related-topics",
  ".off-canvas-list",
  ".left-off-canvas-menu",
  ".right-off-canvas-menu",
  ".mobile-nav",
  ".mobile-menu",
  "[id*='carousel' i]",
  "[id*='partner-grid' i]",
  "[id*='latest-from' i]",
  "[id*='two-cards' i]",
  "[id*='related-articles' i]",
].join(", ");

function attachComputedStyleShim(doc: Document) {
  const docAny = doc as unknown as Record<string, unknown>;
  if (!docAny.styleSheets) {
    docAny.styleSheets = [];
  }
  const view = docAny.defaultView as Record<string, unknown> | undefined;
  if (view && typeof view.getComputedStyle !== "function") {
    view.getComputedStyle = () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      getPropertyValue: () => "",
    });
  }
}

const HIDDEN_STYLE_RE =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*!important)?(?=\s*;|\s*$)|font-size\s*:\s*0(?:px|em|rem|%)?(?:\s*!important)?(?=\s*;|\s*$)|color\s*:\s*transparent(?:\s*!important)?(?=\s*;|\s*$)|text-indent\s*:\s*-\d{4,}|clip-path\s*:\s*inset\(\s*100%)/i;

// Strips invisible Unicode smuggling characters (zero-width, bidi overrides,
// Unicode Tag block U+E0000..U+E007F, soft hyphens, and non-whitespace controls).
const INVISIBLE_UNICODE_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;

export function stripInvisibleUnicode(text: string): string {
  return text.replace(INVISIBLE_UNICODE_RE, "");
}

function stripHiddenElements(root: Document | Element) {
  for (const el of Array.from(root.querySelectorAll("[style]"))) {
    const style = el.getAttribute("style") || "";
    if (HIDDEN_STYLE_RE.test(style)) {
      el.remove();
    }
  }
}

function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

function sanitizeArticleHtml(html: string, baseUrl: string): string {
  const preStripped = stripHtmlComments(html)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  const { document } = parseHTML(`<div id="__bs_root">${preStripped}</div>`);
  const root = document.getElementById("__bs_root");
  if (!root) return preStripped;

  // Remove junk chrome, hidden elements, social widgets, forms, buttons, embeds, inline SVGs
  for (const el of Array.from(
    root.querySelectorAll(`${JUNK_SELECTORS}, header, svg, object, embed, applet, base, meta, link, canvas`)
  )) {
    el.remove();
  }
  stripHiddenElements(root);

  // Remove follow/syndication/share links (Google News, Apple News, social share intents)
  const FOLLOW_HREF_RE =
    /news\.google\.com\/publications|apple\.news\/|flipboard\.com\/@|twitter\.com\/intent|x\.com\/intent|facebook\.com\/sharer|linkedin\.com\/share|reddit\.com\/submit/i;
  const BADGE_IMG_RE =
    /(?:(?:^|[/?_.-])1x1\.(?:gif|png)(?:$|\?)|tracking[-_]?pixel|spacer\.(?:gif|png)|gravatar\.com|favicon|social[-_]?icon|share[-_]?icon|follow[\s%_-]+(?:us|google|apple|on)|google[\s%_-]+news|apple[\s%_-]+news|subscribe[\s%_-]+(?:button|to[\s%_-]+newsletter)|add[\s%_-]+source[\s%_-]+to[\s%_-]+favorites|newsletter[-_]?pill|doubleclick\.net|google-analytics\.com|googletagmanager\.com|scorecardresearch\.com|quantserve\.com|facebook\.com\/tr\b|t\.co\/i\/adsct|bat\.bing\.com)/i;

  for (const a of Array.from(root.querySelectorAll("a[href]"))) {
    const href = a.getAttribute("href") || "";
    const title = a.getAttribute("title") || "";
    if (FOLLOW_HREF_RE.test(href) || /^follow\s+(us|on|google|apple)/i.test(title.trim())) {
      a.remove();
    }
  }

  // Resolve relative links & images, strip noisy inline styles/classes/data-* attributes
  for (const el of Array.from(root.querySelectorAll("*"))) {
    const tag = el.tagName.toLowerCase();
    if (tag === "a") {
      const href = el.getAttribute("href");
      const resolved = resolveUrl(href, baseUrl);
      if (resolved) {
        el.setAttribute("href", stripTrackingParams(resolved));
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      } else {
        el.removeAttribute("href");
      }
    } else if (tag === "img") {
      const rawSrc =
        pickBestFromSrcset(
          el.getAttribute("srcset") || el.getAttribute("srcSet"),
          baseUrl
        ) ||
        resolveUrl(el.getAttribute("data-src") || el.getAttribute("src"), baseUrl);
      const alt = el.getAttribute("alt") || "";
      if (
        !rawSrc ||
        isPlaceholderImg(rawSrc, el.getAttribute("class")) ||
        BADGE_IMG_RE.test(rawSrc) ||
        BADGE_IMG_RE.test(alt)
      ) {
        const fig = el.closest("figure");
        el.remove();
        if (fig && !fig.querySelector("img")) {
          fig.remove();
        }
        continue;
      }
      el.setAttribute("src", rawSrc);
      el.setAttribute("referrerpolicy", "no-referrer");
      el.removeAttribute("srcset");
      el.removeAttribute("srcSet");
      el.removeAttribute("data-src");
      el.setAttribute("loading", "lazy");
    }

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (
        name === "style" ||
        name === "class" ||
        name === "id" ||
        name === "srcset" ||
        name.startsWith("data-") ||
        name.startsWith("on")
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }

  // Strip dangling empty "By" byline divs or empty wrapper divs
  for (const div of Array.from(root.querySelectorAll("div, p"))) {
    const txt = (div.textContent || "").replace(/\s+/g, " ").trim();
    if (!div.querySelector("img") && (txt === "" || /^by\s*$/i.test(txt))) {
      div.remove();
    }
  }

  return root.innerHTML.trim();
}

function htmlToPlainText(html: string): string {
  if (!html) return "";
  const { document } = parseHTML(`<div id="__bs_txt">${stripHtmlComments(html)}</div>`);
  const el = document.getElementById("__bs_txt");
  const raw = el?.textContent ?? html.replace(/<[^>]+>/g, " ");
  return stripInvisibleUnicode(raw).replace(/\s+/g, " ").trim();
}

export async function fetchHtmlHttp(
  url: string,
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<{
  status: number;
  finalUrl: string;
  contentType: string;
  html: string;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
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

function normalizedImageStem(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const file = u.pathname.split("/").pop() || "";
    return file
      .toLowerCase()
      .replace(/\.[a-z0-9]{2,5}$/, "") // strip extension
      .replace(/[._-]\d{3,4}(x\d{3,4})?$/, "") // strip .1200, .3840, -1200x675
      .replace(/[-_](scaled|large|medium|thumb|hero)$/, "");
  } catch {
    return rawUrl.toLowerCase();
  }
}

function normalizeCoverBlocks(doc: Document, baseUrl: string): Map<string, string> {
  const captionLinks = new Map<string, string>();
  for (const cover of Array.from(doc.querySelectorAll(".wp-block-cover"))) {
    const img = cover.querySelector("img");
    const inner = cover.querySelector(".wp-block-cover__inner-container");
    if (!img || !inner) continue;
    const text = stripInvisibleUnicode(inner.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || text.length > 260) continue;

    const link = inner.querySelector("a[href]");
    if (link) {
      const resolved = resolveUrl(link.getAttribute("href"), baseUrl);
      if (resolved) {
        captionLinks.set(text, resolved);
      }
    }

    const fig = doc.createElement("figure");
    fig.appendChild(img.cloneNode(true));
    const cap = doc.createElement("figcaption");
    cap.textContent = text;
    fig.appendChild(cap);

    const postArticle = cover.closest("article.wp-block-post");
    const host =
      postArticle &&
      stripInvisibleUnicode(postArticle.textContent || "")
        .replace(/\s+/g, " ")
        .trim() === text
        ? postArticle
        : cover;
    host.replaceWith(fig);
  }
  return captionLinks;
}

function applyCaptionLinks(html: string, captionLinks: Map<string, string>): string {
  if (!html || captionLinks.size === 0) return html;
  const { document } = parseHTML(`<div id="__bs_cap">${html}</div>`);
  const root = document.getElementById("__bs_cap");
  if (!root) return html;
  for (const cap of Array.from(root.querySelectorAll("figcaption"))) {
    if (cap.querySelector("a")) continue;
    const text = stripInvisibleUnicode(cap.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const href = captionLinks.get(text);
    if (!href) continue;
    cap.textContent = "";
    const a = document.createElement("a");
    a.setAttribute("href", href);
    a.textContent = text;
    cap.appendChild(a);
  }
  return root.innerHTML;
}

function stripDuplicateHeroFromHtml(html: string, heroCandidates: string[]): string {
  if (!html || heroCandidates.length === 0) return html;
  const heroStems = new Set(
    heroCandidates.slice(0, 3).map(normalizedImageStem).filter((s) => s.length >= 4)
  );
  if (heroStems.size === 0) return html;

  const { document } = parseHTML(`<div id="__bs_dedupe">${html}</div>`);
  const root = document.getElementById("__bs_dedupe");
  if (!root) return html;
  const firstImg = root.querySelector("img");
  if (!firstImg) return html;
  const src = firstImg.getAttribute("src") || "";
  if (heroStems.has(normalizedImageStem(src))) {
    const fig = firstImg.closest("figure");
    if (fig && (fig.textContent || "").trim().length < 220) {
      fig.remove();
    } else {
      firstImg.remove();
    }
  }
  return root.innerHTML.trim();
}

export function extractFromHtml(
  html: string,
  url: string,
  httpStatus: number,
  summaryHint?: string
): ExtractedArticle {
  const cleanedHtml = stripHtmlComments(html);
  const { document } = parseHTML(cleanedHtml);
  const jsonLd = collectJsonLdInfo(document, url);

  let title =
    document.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
    document.querySelector("h1")?.textContent?.trim() ||
    document.title?.trim() ||
    "";
  let author =
    document.querySelector('meta[name="author"]')?.getAttribute("content")?.trim() ||
    jsonLd.author;
  let publishedAt =
    document
      .querySelector('meta[property="article:published_time"]')
      ?.getAttribute("content")
      ?.trim() || jsonLd.publishedAt;
  let contentHtml = "";
  let captionLinks = new Map<string, string>();

  // Primary extractor: Defuddle (with getComputedStyle shim for linkedom)
  try {
    const { document: defDoc } = parseHTML(cleanedHtml);
    for (const el of Array.from(defDoc.querySelectorAll(JUNK_SELECTORS))) {
      el.remove();
    }
    stripHiddenElements(defDoc as unknown as Document);
    stripPlaceholderImages(defDoc as unknown as Document);
    captionLinks = normalizeCoverBlocks(defDoc as unknown as Document, url);
    attachComputedStyleShim(defDoc as unknown as Document);
    const DefuddleCtor = (
      Defuddle as unknown as {
        default?: new (
          doc: Document,
          opts?: { url?: string }
        ) => {
          parse: () => {
            content?: string;
            title?: string;
            author?: string;
            published?: string;
          };
        };
      }
    ).default ??
      (Defuddle as unknown as new (
        doc: Document,
        opts?: { url?: string }
      ) => {
        parse: () => {
          content?: string;
          title?: string;
          author?: string;
          published?: string;
        };
      });
    const defuddle = new DefuddleCtor(defDoc as unknown as Document, { url });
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
      const { document: cloned } = parseHTML(cleanedHtml);
      for (const el of Array.from(cloned.querySelectorAll(JUNK_SELECTORS))) {
        el.remove();
      }
      stripHiddenElements(cloned as unknown as Document);
      stripPlaceholderImages(cloned as unknown as Document);
      const fallbackLinks = normalizeCoverBlocks(cloned as unknown as Document, url);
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
          captionLinks = fallbackLinks;
          if (article.title) title = article.title;
          if (article.byline) author = article.byline;
        }
      }
    } catch {
      // fall through to semantic article-body fallback
    }
  }

  // Semantic prose-only fallback (NEVER dump raw document.body with headers/nav/social chrome)
  if (!contentHtml || htmlToPlainText(contentHtml).split(/\s+/).filter(Boolean).length < 30) {
    const { document: cleanDoc } = parseHTML(cleanedHtml);
    for (const el of Array.from(cleanDoc.querySelectorAll(`${JUNK_SELECTORS}, header`))) {
      el.remove();
    }
    stripHiddenElements(cleanDoc as unknown as Document);
    stripPlaceholderImages(cleanDoc as unknown as Document);
    const container =
      cleanDoc.querySelector(
        '[itemprop="articleBody"], #article-body, .article-body, .article-content, .story-body, .entry-content, .post-content, article, main'
      ) || cleanDoc.body;
    if (container) {
      const blocks = Array.from(
        container.querySelectorAll("p, h2, h3, h4, blockquote, figure")
      )
        .filter((el) => {
          const txt = (el.textContent || "").replace(/\s+/g, " ").trim();
          return txt.length >= 25 || el.tagName.toLowerCase() === "figure";
        })
        .map((el) => el.outerHTML);
      if (blocks.length > 0) {
        contentHtml = blocks.join("\n");
      }
    }
  }

  contentHtml = applyCaptionLinks(contentHtml, captionLinks);
  contentHtml = sanitizeArticleHtml(contentHtml, url);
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

  // Remove duplicate leading body image when it matches the hero/og:image candidate
  contentHtml = stripDuplicateHeroFromHtml(contentHtml, imageCandidates);

  const cleanTitle = stripInvisibleUnicode(title).replace(/\s+/g, " ").trim();
  const cleanAuthor = author
    ? stripInvisibleUnicode(author).replace(/\s+/g, " ").trim() || undefined
    : undefined;

  return {
    title: cleanTitle,
    author: cleanAuthor,
    publishedAt: publishedAt || undefined,
    contentHtml,
    contentText,
    wordCount,
    isPaywalled,
    imageCandidates,
  };
}
