import { parseHTML } from "linkedom";
import { extractFromHtml, fetchHtmlHttp } from "./extract.js";
import { extractLogoCandidateFromHtml } from "./logo.js";
import { findShimForUrl } from "./shims/registry.js";
import { attachBroadsheetParams, splitBroadsheetParams } from "./shims/url-params.js";
import type { ProbeResponse } from "./shims/types.js";

function looksLikeFeed(contentType: string, body: string): boolean {
  const head = body.slice(0, 4096).trimStart();
  if (/^<oembed\b|<oembed\b/i.test(head)) return false;
  if (/<rss\b|<feed\b|<rdf:RDF\b/i.test(head)) return true;
  if (head.startsWith("{") && head.includes("https://jsonfeed.org/version")) {
    return true;
  }
  const ct = contentType.toLowerCase();
  if (
    (ct.includes("application/rss+xml") ||
      ct.includes("application/atom+xml") ||
      ct.includes("application/feed+json")) &&
    !head.toLowerCase().startsWith("<!doctype html") &&
    !head.toLowerCase().startsWith("<html")
  ) {
    return true;
  }
  return false;
}

function parseFeedMetadataAndSampleLink(body: string, feedUrl: string): {
  title: string | null;
  description: string | null;
  siteUrl: string | null;
  sampleArticleUrl: string | null;
  sampleSummary: string | null;
} {
  const trimmed = body.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const json = JSON.parse(trimmed);
      const firstItem = Array.isArray(json.items) ? json.items[0] : undefined;
      return {
        title: typeof json.title === "string" ? json.title : null,
        description: typeof json.description === "string" ? json.description : null,
        siteUrl: typeof json.home_page_url === "string" ? json.home_page_url : null,
        sampleArticleUrl:
          typeof firstItem?.url === "string" ? firstItem.url : null,
        sampleSummary:
          typeof firstItem?.summary === "string" ? firstItem.summary : null,
      };
    } catch {
      return {
        title: null,
        description: null,
        siteUrl: null,
        sampleArticleUrl: null,
        sampleSummary: null,
      };
    }
  }

  const stripCdata = (s: string) =>
    s.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, "$1").trim();

  const channelMatch = body.match(/<channel\b[^>]*>([\s\S]*?)<item\b/i);
  const headerChunk = channelMatch ? channelMatch[1] : body.slice(0, 4000);
  const titleMatch = headerChunk.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const descMatch = headerChunk.match(
    /<(?:description|subtitle)\b[^>]*>([\s\S]*?)<\/(?:description|subtitle)>/i
  );

  // Extract first <item> or <entry> link
  const itemMatch = body.match(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/i);
  let sampleArticleUrl: string | null = null;
  let sampleSummary: string | null = null;
  if (itemMatch) {
    const itemXml = itemMatch[1];
    const atomAlternateLink = itemXml.match(
      /<link\b(?=[^>]*\brel=["']alternate["'])[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i
    );
    const atomLink = itemXml.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
    const rssLink = itemXml.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const guidMatch = itemXml.match(/<guid\b([^>]*)>([\s\S]*?)<\/guid>/i);
    const guidPermalink =
      guidMatch &&
      !/isPermaLink\s*=\s*["']false["']/i.test(guidMatch[1]) &&
      /^https?:\/\//i.test(stripCdata(guidMatch[2]))
        ? stripCdata(guidMatch[2])
        : null;
    const rawLink =
      atomAlternateLink?.[1] ??
      atomLink?.[1] ??
      (rssLink ? stripCdata(rssLink[1]) : null) ??
      guidPermalink;
    if (rawLink) {
      try {
        sampleArticleUrl = new URL(rawLink.trim(), feedUrl).toString();
      } catch {
        sampleArticleUrl = null;
      }
    }
    const sumMatch = itemXml.match(
      /<(?:description|summary)\b[^>]*>([\s\S]*?)<\/(?:description|summary)>/i
    );
    const cleanedSum = sumMatch
      ? stripCdata(sumMatch[1]).replace(/<[^>]+>/g, " ").trim()
      : "";
    if (cleanedSum) {
      sampleSummary = cleanedSum;
    } else {
      const contentMatch = itemXml.match(
        /<(?:content:encoded|content)\b[^>]*>([\s\S]*?)<\/(?:content:encoded|content)>/i
      );
      const cleanedContent = contentMatch
        ? stripCdata(contentMatch[1]).replace(/<[^>]+>/g, " ").trim()
        : "";
      if (cleanedContent) sampleSummary = cleanedContent;
    }
  }

  let siteUrl: string | null = null;
  try {
    siteUrl = new URL(feedUrl).origin;
  } catch {
    siteUrl = null;
  }

  return {
    title: titleMatch ? stripCdata(titleMatch[1]) : null,
    description: descMatch ? stripCdata(descMatch[1]) : null,
    siteUrl,
    sampleArticleUrl,
    sampleSummary,
  };
}

function discoverAlternateFeedUrl(html: string, baseUrl: string): string | null {
  const { document } = parseHTML(html);
  const links = Array.from(document.querySelectorAll('link[rel~="alternate"][href]'));
  const preferredTypes = [
    "application/atom+xml",
    "application/rss+xml",
    "application/feed+json",
  ];
  for (const preferred of preferredTypes) {
    for (const link of links) {
      const type = (link.getAttribute("type") || "").toLowerCase();
      const href = (link.getAttribute("href") || "").trim();
      if (!href || type.includes("oembed") || href.toLowerCase().includes("oembed")) {
        continue;
      }
      if (type.includes(preferred)) {
        try {
          return new URL(href, baseUrl).toString();
        } catch {
          // ignore
        }
      }
    }
  }

  // Fallback: check <a> links pointing directly to an RSS/Atom feed
  for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
    const href = (anchor.getAttribute("href") || "").trim();
    if (!href) continue;
    if (/(\/rss(\.xml|\.ashx)?|\/atom\.xml|\/feed(\.xml|\/all|\/)?|\.rss)$/i.test(href)) {
      try {
        const u = new URL(href, baseUrl);
        if (u.protocol === "http:" || u.protocol === "https:") {
          return u.toString();
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

const KNOWN_SITE_FEEDS: Record<string, string[]> = {
  "www.abc.net.au": [
    "https://www.abc.net.au/news/feed/51120/rss.xml",
    "https://www.abc.net.au/news/feed/45910/rss.xml",
  ],
  "abc.net.au": [
    "https://www.abc.net.au/news/feed/51120/rss.xml",
    "https://www.abc.net.au/news/feed/45910/rss.xml",
  ],
  "www.itnews.com.au": ["https://www.itnews.com.au/RSS/rss.ashx"],
  "www.guitarworld.com": ["https://www.guitarworld.com/feeds/all", "https://www.guitarworld.com/rss.xml"],
  "bigthink.com": ["https://bigthink.com/feed/all", "https://bigthink.com/feed/"],
  "www.carexpert.com.au": ["https://www.carexpert.com.au/feed"],
  "www.mbr.co.uk": ["https://www.mbr.co.uk/feed"],
  "au.pcmag.com": ["https://au.pcmag.com/feed.xml"],
  "www.bloomberg.com": ["https://feeds.bloomberg.com/markets/news.rss"],
  "hbr.org": ["https://feeds.hbr.org/harvardbusiness"],
  "www.soundonsound.com": ["https://www.soundonsound.com/rss.xml", "https://www.soundonsound.com/news/sosrssfeed.php"],
  "www.production-expert.com": ["https://www.production-expert.com/production-expert-1?format=rss"],
  "www.gearpatrol.com": ["https://www.gearpatrol.com/feed/"],
};

export async function probeUrl(inputUrl: string): Promise<ProbeResponse> {
  const normalizedUrl = /^https?:\/\//i.test(inputUrl)
    ? inputUrl
    : `https://${inputUrl}`;
  const { cleanUrl, entries: bsEntries } = splitBroadsheetParams(normalizedUrl);

  let initial;
  try {
    initial = await fetchHtmlHttp(cleanUrl, 10_000);
  } catch (err) {
    return {
      status: "error",
      site_url: attachBroadsheetParams(cleanUrl, bsEntries),
      feed_url: null,
      title: normalizedUrl,
      description: null,
      suggested_shim_id: findShimForUrl(cleanUrl)?.id ?? null,
      logo_candidate: null,
      diagnostics: `Failed to fetch URL: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (initial.status >= 400 && initial.status !== 401 && initial.status !== 402 && initial.status !== 403) {
    return {
      status: "error",
      site_url: attachBroadsheetParams(initial.finalUrl, bsEntries),
      feed_url: null,
      title: initial.finalUrl,
      description: null,
      suggested_shim_id: findShimForUrl(initial.finalUrl)?.id ?? null,
      logo_candidate: null,
      diagnostics: `HTTP ${initial.status} fetching ${initial.finalUrl}`,
    };
  }

  let siteUrl = initial.finalUrl;
  let feedUrl: string | null = null;
  let feedBody: string | null = null;
  let homepageHtml: string | null = null;
  let pageTitle: string | null = null;
  let pageDescription: string | null = null;

  if (looksLikeFeed(initial.contentType, initial.html)) {
    feedUrl = initial.finalUrl;
    feedBody = initial.html;
    const meta = parseFeedMetadataAndSampleLink(feedBody, feedUrl);
    if (meta.siteUrl) {
      siteUrl = meta.siteUrl;
      try {
        const home = await fetchHtmlHttp(siteUrl, 6_000);
        if (home.status < 400) homepageHtml = home.html;
      } catch {
        // homepage fetch is best-effort for logo extraction
      }
    }
  } else {
    homepageHtml = initial.html;
    const { document } = parseHTML(homepageHtml);
    pageTitle =
      document.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() ||
      document.title?.trim() ||
      null;
    pageDescription =
      document.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ||
      document.querySelector('meta[property="og:description"]')?.getAttribute("content")?.trim() ||
      null;

    feedUrl = discoverAlternateFeedUrl(homepageHtml, initial.finalUrl);
    if (feedUrl) {
      try {
        const feedRes = await fetchHtmlHttp(feedUrl, 6_000);
        if (feedRes.status < 400 && looksLikeFeed(feedRes.contentType, feedRes.html)) {
          feedBody = feedRes.html;
          feedUrl = feedRes.finalUrl;
        } else {
          feedUrl = null;
        }
      } catch {
        feedUrl = null;
      }
    }

    // Fallback: probe known site feeds & common feed paths in parallel (5s timeout each)
    // so sites without RSS never stall /probe for 30+ seconds.
    if (!feedUrl) {
      const parsedFinal = new URL(initial.finalUrl);
      const origin = parsedFinal.origin;
      const host = parsedFinal.hostname.toLowerCase();
      const candidates = Array.from(
        new Set<string>([
          ...(KNOWN_SITE_FEEDS[host] || []),
          `${origin}/feed`,
          `${origin}/rss.xml`,
          `${origin}/feed.xml`,
          `${origin}/atom.xml`,
          `${origin}/rss`,
          `${origin}/feeds/all`,
        ])
      );
      const settled = await Promise.allSettled(
        candidates.map(async (candidateUrl) => {
          const feedRes = await fetchHtmlHttp(candidateUrl, 5_000);
          if (feedRes.status < 400 && looksLikeFeed(feedRes.contentType, feedRes.html)) {
            return { body: feedRes.html, url: feedRes.finalUrl };
          }
          return null;
        })
      );
      for (const result of settled) {
        if (result.status === "fulfilled" && result.value) {
          feedBody = result.value.body;
          feedUrl = result.value.url;
          break;
        }
      }
    }
  }

  const logoCandidate = homepageHtml
    ? extractLogoCandidateFromHtml(homepageHtml, siteUrl)
    : null;
  const matchedShim = findShimForUrl(siteUrl) ?? findShimForUrl(normalizedUrl);

  const isInterstitialTitle = (t: string | null): boolean =>
    !t ||
    /^(just a moment|attention required|access denied|403 forbidden|checking your browser|please wait|robot or human)/i.test(
      t.trim()
    );

  if (!feedUrl || !feedBody) {
    const cleanTitle =
      matchedShim?.name ||
      (!isInterstitialTitle(pageTitle) ? pageTitle : null) ||
      new URL(siteUrl).hostname;
    return {
      status: "needs_shim",
      site_url: attachBroadsheetParams(siteUrl, bsEntries),
      feed_url: null,
      title: cleanTitle,
      description: pageDescription,
      suggested_shim_id: matchedShim?.id ?? null,
      logo_candidate: logoCandidate,
      diagnostics: matchedShim
        ? `No RSS/Atom/JSON feed found; matched registered Playwright shim '${matchedShim.id}'.`
        : "No RSS/Atom/JSON feed discovered; site requires a custom Playwright shim.",
    };
  }

  const feedMeta = parseFeedMetadataAndSampleLink(feedBody, feedUrl);
  const title = feedMeta.title || pageTitle || new URL(siteUrl).hostname;
  const description = feedMeta.description || pageDescription;

  // Test one sample article for paywalls or extraction issues (6s cap)
  if (feedMeta.sampleArticleUrl) {
    try {
      const sampleRes = await fetchHtmlHttp(feedMeta.sampleArticleUrl, 6_000);
      const extracted = extractFromHtml(
        sampleRes.html,
        sampleRes.finalUrl,
        sampleRes.status,
        feedMeta.sampleSummary ?? undefined
      );
      if (extracted.isPaywalled) {
        return {
          status: "paywalled_link_only",
          site_url: siteUrl,
          feed_url: feedUrl,
          title,
          description,
          suggested_shim_id: null,
          logo_candidate: logoCandidate,
          diagnostics: `Valid feed discovered, but sample article appears paywalled (HTTP ${sampleRes.status}, ${extracted.wordCount} words).`,
        };
      }
      return {
        status: "ready",
        site_url: siteUrl,
        feed_url: feedUrl,
        title,
        description,
        suggested_shim_id: null,
        logo_candidate: logoCandidate,
        diagnostics: `Valid feed discovered; sample article extracted (${extracted.wordCount} words).`,
      };
    } catch (err) {
      return {
        status: "ready",
        site_url: siteUrl,
        feed_url: feedUrl,
        title,
        description,
        suggested_shim_id: null,
        logo_candidate: logoCandidate,
        diagnostics: `Valid feed discovered; sample article probe skipped (${err instanceof Error ? err.message : String(err)}).`,
      };
    }
  }

  return {
    status: "ready",
    site_url: siteUrl,
    feed_url: feedUrl,
    title,
    description,
    suggested_shim_id: null,
    logo_candidate: logoCandidate,
    diagnostics: "Valid feed discovered.",
  };
}
