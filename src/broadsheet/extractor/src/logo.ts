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

export function extractLogoCandidateFromHtml(
  html: string,
  siteUrl: string
): LogoCandidate | null {
  const { document } = parseHTML(html);

  // 1. Inline <svg> in <header> or <nav> with positive viewBox/dimensions and aspect ratio > 1.5
  const svgSelectors = [
    'header a[href="/"] svg',
    'nav a[href="/"] svg',
    'header svg[class*="logo" i]',
    'nav svg[class*="logo" i]',
    'header a[class*="logo" i] svg',
  ];
  for (const selector of svgSelectors) {
    const candidates = Array.from(document.querySelectorAll(selector));
    for (const svg of candidates) {
      const ratio = parseSvgAspectRatio(svg);
      if (ratio !== null && ratio > 1.5) {
        return {
          kind: "inline_svg",
          svg_markup: svg.outerHTML,
          image_url: null,
        };
      }
    }
  }

  // 2. JSON-LD Publisher Logo (Organization / NewsMediaOrganization)
  const jsonLdLogo = extractJsonLdLogo(document, siteUrl);
  if (jsonLdLogo) {
    return {
      kind: "image_url",
      svg_markup: null,
      image_url: jsonLdLogo,
    };
  }

  // 3. Header <img> wordmark
  const headerImgs = Array.from(document.querySelectorAll("header img, nav img"));
  for (const img of headerImgs) {
    const attrs = [
      img.getAttribute("alt") || "",
      img.getAttribute("class") || "",
      img.getAttribute("id") || "",
      img.getAttribute("src") || "",
    ].join(" ");
    if (!/logo|brand|masthead/i.test(attrs)) continue;

    const w = Number.parseFloat(img.getAttribute("width") || "");
    const h = Number.parseFloat(img.getAttribute("height") || "");
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w / h <= 1.6) {
      continue;
    }

    const imgUrl = resolveUrl(img.getAttribute("src"), siteUrl);
    if (imgUrl) {
      return {
        kind: "image_url",
        svg_markup: null,
        image_url: imgUrl,
      };
    }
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
