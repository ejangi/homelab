import { anthropicNewsShim } from "./anthropic-news.js";
import { EDITORIAL_SHIMS } from "./editorial-shims.js";
import { jsArticleListShim } from "./js-news-shim.js";
import { nikeCatalogShim } from "./nike-catalog.js";
import { pumaMclarenShim } from "./puma-mclaren.js";
import { theIconicShim } from "./theiconic-adidas-bags.js";
import type { SiteShim } from "./types.js";

export const SHIMS: SiteShim[] = [
  pumaMclarenShim,
  theIconicShim,
  nikeCatalogShim,
  anthropicNewsShim,
  ...EDITORIAL_SHIMS,
  jsArticleListShim,
];

export function getShimById(id: string): SiteShim | undefined {
  return SHIMS.find((shim) => shim.id === id);
}

export function findShimForUrl(rawUrl: string): SiteShim | undefined {
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }

  for (const shim of SHIMS) {
    const domainMatched = shim.matchDomains.some((domain) => {
      const normalized = domain.toLowerCase();
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    });
    if (!domainMatched) continue;
    if (shim.matchUrlPattern && !shim.matchUrlPattern.test(rawUrl)) continue;
    return shim;
  }
  return undefined;
}
