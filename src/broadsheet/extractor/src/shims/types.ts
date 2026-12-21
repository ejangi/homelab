import type { Browser } from "playwright";

export interface RawShimItem {
  guid: string;
  canonicalUrl: string;
  title: string;
  author?: string;
  publishedAt: string; // ISO-8601
  summaryRaw?: string;
  sourceImageUrl?: string;
}

export interface ExtractedArticle {
  title: string;
  author?: string;
  publishedAt?: string;
  contentHtml: string;
  contentText: string;
  wordCount: number;
  isPaywalled: boolean;
  imageCandidates: string[];
}

export interface SiteShim {
  id: string;
  name: string;
  matchDomains: string[];
  /** Optional URL pattern to scope a shim to specific sections/paths on a domain. */
  matchUrlPattern?: RegExp;
  discoverItems(siteUrl: string, browser: Browser): Promise<RawShimItem[]>;
  extractArticle?(articleUrl: string, browser: Browser): Promise<ExtractedArticle>;
}

export interface LogoCandidate {
  kind: "inline_svg" | "image_url";
  svg_markup: string | null;
  image_url: string | null;
}

export interface ProbeResponse {
  status: "ready" | "paywalled_link_only" | "needs_shim" | "error";
  site_url: string;
  feed_url: string | null;
  title: string;
  description: string | null;
  suggested_shim_id: string | null;
  logo_candidate: LogoCandidate | null;
  diagnostics: string;
}
