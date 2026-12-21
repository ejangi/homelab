import { jsArticleListShim } from "./js-news-shim.js";
import { pumaMclarenShim } from "./puma-mclaren.js";
import { theIconicShim } from "./theiconic-adidas-bags.js";
import type { SiteShim } from "./types.js";

export const SHIMS: SiteShim[] = [
  pumaMclarenShim,
  theIconicShim,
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
    for (const domain of shim.matchDomains) {
      const normalized = domain.toLowerCase();
      if (hostname === normalized || hostname.endsWith(`.${normalized}`)) {
        return shim;
      }
    }
  }
  return undefined;
}
