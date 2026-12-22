import Fastify from "fastify";
import { chromium, type Browser } from "playwright";
import { extractFromHtml, fetchHtmlBrowser, fetchHtmlHttp } from "./extract.js";
import { extractLogoCandidateFromHtml } from "./logo.js";
import { probeUrl } from "./probe.js";
import { getShimById, SHIMS } from "./shims/registry.js";
import { splitBroadsheetParams } from "./shims/url-params.js";

const PORT = Number(process.env.PORT || "3000");

const app = Fastify({ logger: true });

let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium
      .launch({
        headless: true,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  const browser = await browserPromise;
  if (!browser.isConnected()) {
    browserPromise = null;
    return getBrowser();
  }
  return browser;
}

app.get("/healthz", async () => {
  return {
    status: "ok",
    shims: SHIMS.map((s) => ({
      id: s.id,
      name: s.name,
      match_domains: s.matchDomains,
    })),
  };
});

app.get("/shims", async () => {
  return {
    shims: SHIMS.map((s) => ({
      id: s.id,
      name: s.name,
      match_domains: s.matchDomains,
    })),
  };
});

app.post<{ Body: { url?: string } }>("/probe", async (req, reply) => {
  const url = req.body?.url?.trim();
  if (!url) {
    return reply.code(400).send({ error: "Missing required field: url" });
  }
  const result = await probeUrl(url);
  req.log.info(
    {
      probe_url: url,
      status: result.status,
      site_url: result.site_url,
      feed_url: result.feed_url,
      suggested_shim_id: result.suggested_shim_id,
      logo_kind: result.logo_candidate?.kind ?? null,
      diagnostics: result.diagnostics,
    },
    "probe_result"
  );
  return result;
});

app.post<{ Body: { site_url?: string } }>("/extract-logo", async (req, reply) => {
  const siteUrl = req.body?.site_url?.trim();
  if (!siteUrl) {
    return reply.code(400).send({ error: "Missing required field: site_url" });
  }
  try {
    const { cleanUrl } = splitBroadsheetParams(siteUrl);
    const res = await fetchHtmlHttp(cleanUrl);
    const logoCandidate = extractLogoCandidateFromHtml(res.html, res.finalUrl);
    return { site_url: res.finalUrl, logo_candidate: logoCandidate };
  } catch (err) {
    return reply.code(502).send({
      error: `Failed to fetch site_url: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
});

app.post<{
  Body: {
    url?: string;
    shim_id?: string;
    use_browser?: boolean;
    summary_hint?: string;
  };
}>("/extract", async (req, reply) => {
  const url = req.body?.url?.trim();
  if (!url) {
    return reply.code(400).send({ error: "Missing required field: url" });
  }

  const shimId = req.body?.shim_id?.trim();
  if (shimId) {
    const shim = getShimById(shimId);
    if (shim?.extractArticle) {
      const browser = await getBrowser();
      const extracted = await shim.extractArticle(url, browser);
      return {
        title: extracted.title,
        author: extracted.author ?? null,
        published_at: extracted.publishedAt ?? null,
        content_html: extracted.contentHtml,
        content_text: extracted.contentText,
        word_count: extracted.wordCount,
        is_paywalled: extracted.isPaywalled,
        image_candidates: extracted.imageCandidates,
      };
    }
  }

  try {
    if (req.body?.use_browser) {
      const browser = await getBrowser();
      const fetched = await fetchHtmlBrowser(url, browser);
      const extracted = extractFromHtml(
        fetched.html,
        fetched.finalUrl,
        fetched.status,
        req.body?.summary_hint
      );
      return {
        title: extracted.title,
        author: extracted.author ?? null,
        published_at: extracted.publishedAt ?? null,
        content_html: extracted.contentHtml,
        content_text: extracted.contentText,
        word_count: extracted.wordCount,
        is_paywalled: extracted.isPaywalled,
        image_candidates: extracted.imageCandidates,
      };
    }

    const fetched = await fetchHtmlHttp(url);
    const extracted = extractFromHtml(
      fetched.html,
      fetched.finalUrl,
      fetched.status,
      req.body?.summary_hint
    );
    return {
      title: extracted.title,
      author: extracted.author ?? null,
      published_at: extracted.publishedAt ?? null,
      content_html: extracted.contentHtml,
      content_text: extracted.contentText,
      word_count: extracted.wordCount,
      is_paywalled: extracted.isPaywalled,
      image_candidates: extracted.imageCandidates,
    };
  } catch (err) {
    return reply.code(502).send({
      error: `Extraction failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
});

app.post<{ Body: { shim_id?: string; site_url?: string } }>(
  "/shim/items",
  async (req, reply) => {
    const shimId = req.body?.shim_id?.trim();
    const siteUrl = req.body?.site_url?.trim();
    if (!shimId || !siteUrl) {
      return reply
        .code(400)
        .send({ error: "Missing required fields: shim_id and site_url" });
    }
    const shim = getShimById(shimId);
    if (!shim) {
      return reply.code(404).send({ error: `Unknown shim_id: ${shimId}` });
    }
    try {
      const browser = await getBrowser();
      const items = await shim.discoverItems(siteUrl, browser);
      return {
        shim_id: shim.id,
        items: items.map((item) => ({
          guid: item.guid,
          canonical_url: item.canonicalUrl,
          title: item.title,
          author: item.author ?? null,
          published_at: item.publishedAt,
          summary_raw: item.summaryRaw ?? null,
          source_image_url: item.sourceImageUrl ?? null,
        })),
      };
    } catch (err) {
      return reply.code(502).send({
        error: `Shim '${shimId}' failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
);

async function shutdown() {
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null);
    if (browser) await browser.close();
  }
  await app.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

app.listen({ port: PORT, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
