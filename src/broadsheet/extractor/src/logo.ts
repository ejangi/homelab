import { parseHTML } from "linkedom";
import type { LogoCandidate } from "./shims/types.js";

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

function parseSvgAspectRatio(svgEl: Element): number | null {
  const viewBox = svgEl.getAttribute("viewBox") || svgEl.getAttribute("viewbox");
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return parts[2] / parts[3];
    }
  }
  const widthAttr = svgEl.getAttribute("width");
  const heightAttr = svgEl.getAttribute("height");
  const w = widthAttr ? Number.parseFloat(widthAttr) : NaN;
  const h = heightAttr ? Number.parseFloat(heightAttr) : NaN;
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return w / h;
  }
  return null;
}

function extractJsonLdLogo(document: Document, baseUrl: string): string | null {
  const scripts = Array.from(
    document.querySelectorAll('script[type="application/ld+json"]')
  );
  const visit = (node: unknown): string | null => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item);
        if (found) return found;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;
    const rawType = obj["@type"];
    const types = Array.isArray(rawType) ? rawType : [rawType];
    const isOrg = types.some(
      (t) => t === "Organization" || t === "NewsMediaOrganization" || t === "Publisher"
    );
    if (isOrg && obj.logo) {
      if (typeof obj.logo === "string") {
        return resolveUrl(obj.logo, baseUrl);
      }
      if (typeof obj.logo === "object" && obj.logo !== null) {
        const logoObj = obj.logo as Record<string, unknown>;
        if (typeof logoObj.url === "string") {
          return resolveUrl(logoObj.url, baseUrl);
        }
      }
    }
    if (obj.publisher) {
      const found = visit(obj.publisher);
      if (found) return found;
    }
    if (obj["@graph"]) {
      const found = visit(obj["@graph"]);
      if (found) return found;
    }
    return null;
  };

  for (const script of scripts) {
    try {
      const parsed = JSON.parse(script.textContent || "");
      const found = visit(parsed);
      if (found) return found;
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return null;
}

function isSameOriginHomeLink(a: Element | null, siteOrigin: string): "home" | "same" | "external" | "none" {
  if (!a) return "none";
  const href = (a.getAttribute("href") || "").trim();
  if (!href) return "none";
  if (href === "/" || href === "./") return "home";
  try {
    const u = new URL(href, siteOrigin);
    if (u.origin !== siteOrigin) return "external";
    if (u.pathname === "/" || u.pathname === "") return "home";
    return "same";
  } catch {
    return "none";
  }
}

function hostnameBrandTokens(siteUrl: string): string[] {
  try {
    const host = new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".").filter((p) => p.length >= 4 && !["co", "com", "net", "org", "gov", "edu", "au", "uk", "nz", "news"].includes(p));
    return parts;
  } catch {
    return [];
  }
}

function matchesBrandTokens(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const compact = haystack.toLowerCase().replace(/[^a-z0-9]/g, "");
  return tokens.some((tok) => compact.includes(tok));
}

export function extractLogoCandidateFromHtml(
  html: string,
  siteUrl: string
): LogoCandidate | null {
  const { document } = parseHTML(html);
  let siteOrigin = "";
  try {
    siteOrigin = new URL(siteUrl).origin;
  } catch {
    siteOrigin = "";
  }
  const brandTokens = hostnameBrandTokens(siteUrl);

  // 1. Inline <svg> in <header> or <nav> with positive viewBox/dimensions and aspect ratio > 1.5
  const svgSelectors = [
    'header a[href="/"] svg',
    'nav a[href="/"] svg',
    'header svg[class*="logo" i]',
    'nav svg[class*="logo" i]',
    'header a[class*="logo" i] svg',
  ];
  let bestSvg: { score: number; markup: string } | null = null;
  const seenSvgs = new Set<Element>();
  for (const selector of svgSelectors) {
    const candidates = Array.from(document.querySelectorAll(selector));
    for (const svg of candidates) {
      if (seenSvgs.has(svg)) continue;
      seenSvgs.add(svg);
      const ratio = parseSvgAspectRatio(svg);
      if (ratio === null || ratio <= 1.5) continue;

      const anchor = svg.closest("a");
      const linkKind = isSameOriginHomeLink(anchor, siteOrigin);
      if (linkKind === "external") continue;

      const meta = [
        svg.getAttribute("class") || "",
        svg.getAttribute("id") || "",
        svg.getAttribute("aria-label") || "",
        svg.querySelector("title")?.textContent || "",
        anchor?.getAttribute("aria-label") || "",
        anchor?.getAttribute("title") || "",
      ].join(" ");

      let score = 1;
      if (linkKind === "home") score += 4;
      if (matchesBrandTokens(meta, brandTokens)) score += 4;
      if (/group company|powered by|sponsor/i.test(meta)) score -= 5;

      if (!bestSvg || score > bestSvg.score) {
        bestSvg = { score, markup: svg.outerHTML };
      }
    }
  }
  if (bestSvg && bestSvg.score > 0) {
    return {
      kind: "inline_svg",
      svg_markup: bestSvg.markup,
      image_url: null,
    };
  }

  // 2. Header <img> wordmark — scored so the site's own homepage masthead logo beats
  // parent-company / network utility-bar badges (e.g. "A Vinyl Group Company" above Rolling Stone).
  const headerImgs = Array.from(document.querySelectorAll("header img, nav img"));
  let bestImg: { score: number; url: string } | null = null;
  for (const img of headerImgs) {
    const alt = img.getAttribute("alt") || "";
    const cls = img.getAttribute("class") || "";
    const id = img.getAttribute("id") || "";
    const src = img.getAttribute("src") || "";
    const attrs = [alt, cls, id, src].join(" ");
    if (!/logo|brand|masthead/i.test(attrs)) continue;

    const w = Number.parseFloat(img.getAttribute("width") || "");
    const h = Number.parseFloat(img.getAttribute("height") || "");
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w / h <= 1.6) {
      continue;
    }

    const imgUrl = resolveUrl(src, siteUrl);
    if (!imgUrl) continue;

    const anchor = img.closest("a");
    const linkKind = isSameOriginHomeLink(anchor, siteOrigin);
    if (linkKind === "external") continue;

    let score = 1;
    if (linkKind === "home") score += 4;
    if (matchesBrandTokens(`${alt} ${src} ${cls}`, brandTokens)) score += 4;
    if (/logo|brand|masthead/i.test(`${alt} ${cls} ${id}`)) score += 1;
    if (/group company|media group|powered by|sponsor|vinyl/i.test(alt) && !matchesBrandTokens(alt, brandTokens)) {
      score -= 4;
    }

    if (!bestImg || score > bestImg.score) {
      bestImg = { score, url: imgUrl };
    }
  }
  if (bestImg && bestImg.score >= 5) {
    return {
      kind: "image_url",
      svg_markup: null,
      image_url: bestImg.url,
    };
  }

  // 3. JSON-LD Publisher Logo (Organization / NewsMediaOrganization)
  const jsonLdLogo = extractJsonLdLogo(document, siteUrl);
  if (jsonLdLogo) {
    return {
      kind: "image_url",
      svg_markup: null,
      image_url: jsonLdLogo,
    };
  }

  if (bestImg && bestImg.score > 0) {
    return {
      kind: "image_url",
      svg_markup: null,
      image_url: bestImg.url,
    };
  }

  // 4. Square Icon Fallback
  const iconSelectors = [
    'link[rel="icon"][type="image/svg+xml"]',
    'link[rel="apple-touch-icon"]',
    'link[rel="apple-touch-icon-precomposed"]',
    'link[rel="icon"]',
    'link[rel="shortcut icon"]',
  ];
  for (const selector of iconSelectors) {
    const link = document.querySelector(selector);
    const href = resolveUrl(link?.getAttribute("href"), siteUrl);
    if (href) {
      return {
        kind: "image_url",
        svg_markup: null,
        image_url: href,
      };
    }
  }

  return null;
}
