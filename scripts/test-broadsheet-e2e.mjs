#!/usr/bin/env node
/**
 * End-to-End test suite for Broadsheet (/news/) running in Docker Compose.
 *
 * Exercises:
 * 1. Caddy sub-path routing (/news/, /news/api/*, /news/media/*, /.well-known/*)
 * 2. OpenAPI 3.1 generation & WebAuthn passkey challenge creation (register + login)
 * 3. Probe + subscribe + poll + horizontal per-domain extraction for:
 *    - Standard RSS site with inline SVG logo & 1200x720 hero PNG image
 *    - Paywalled RSS site (JSON-LD isAccessibleForFree: false)
 *    - JS-only non-RSS site (Playwright `js-article-list` shim)
 * 4. Media normalization (SVG currentColor logo + WebP resized thumbnail + Cache-Control)
 * 5. Stage 1 CPU embeddings (fastembed) + pgvector + hybrid search
 * 6. Idempotent delta-sync events, Layer 1-3 preference memory, & Today magazine composer
 * 7. Full cleanup of test user, feeds, and articles
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Allow self-signed TLS on Caddy's local diagnostic listener (localhost:8080)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_ORIGIN = process.env.BROADSHEET_TEST_ORIGIN || "https://localhost:8080";
const API_BASE = `${BASE_ORIGIN}/news/api/v1`;

const FIXTURE_SCRIPT = `
import http from "node:http";
import zlib from "node:zlib";

function makePng(width, height, r = 34, g = 112, b = 186, a = 255) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowOff + 1 + x * 4;
      raw[px] = (r + Math.floor((x * 60) / width)) & 255;
      raw[px + 1] = (g + Math.floor((y * 60) / height)) & 255;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

const HERO_PNG_1 = makePng(1200, 720, 30, 120, 200);
const HERO_PNG_2 = makePng(1200, 720, 180, 60, 40);
const base = "http://broadsheet-e2e.local:18080";

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", base);
  const nowIso = new Date().toISOString();

  if (url.pathname === "/hero1.png") {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(HERO_PNG_1);
  }
  if (url.pathname === "/hero2.png") {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(HERO_PNG_2);
  }
  if (url.pathname === "/rss-site") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(\`<!doctype html><html><head>
      <title>Fixture Engineering Daily</title>
      <meta name="description" content="Self-hosted systems & Rust engineering journalism." />
      <link rel="alternate" type="application/rss+xml" href="\${base}/rss-site/feed.xml" />
    </head><body>
      <header><a href="/"><svg viewBox="0 0 240 60" width="240" height="60"><rect width="240" height="60" fill="#ffffff"/><path d="M10 10 H230 V50 H10 Z" fill="#111111"/></svg></a></header>
      <main><h1>Fixture Engineering Daily</h1></main>
    </body></html>\`);
  }
  if (url.pathname === "/rss-site/feed.xml") {
    res.writeHead(200, { "Content-Type": "application/rss+xml; charset=utf-8" });
    return res.end(\`<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <title>Fixture Engineering Daily</title>
        <link>\${base}/rss-site</link>
        <description>Systems engineering news</description>
        <item>
          <guid>rss-art-1</guid>
          <title>Quantum-Resilient Postgres Vector Indexing Arrives in Homelabs</title>
          <link>\${base}/rss-site/article-1</link>
          <pubDate>\${new Date().toUTCString()}</pubDate>
          <description>Deep dive into pgvector HNSW performance on self-hosted Postgres 17 instances.</description>
        </item>
        <item>
          <guid>rss-art-2</guid>
          <title>Building Polite Horizontal Feed Crawlers in Rust</title>
          <link>\${base}/rss-site/article-2</link>
          <pubDate>\${new Date(Date.now() - 60000).toUTCString()}</pubDate>
          <description>How per-domain token buckets avoid rate limiting across dozens of publications.</description>
        </item>
      </channel></rss>\`);
  }
  if (url.pathname === "/rss-site/article-1" || url.pathname === "/rss-site/article-2") {
    const isFirst = url.pathname.endsWith("article-1");
    const img = isFirst ? \`\${base}/hero1.png\` : \`\${base}/hero2.png\`;
    const title = isFirst
      ? "Quantum-Resilient Postgres Vector Indexing Arrives in Homelabs"
      : "Building Polite Horizontal Feed Crawlers in Rust";
    const bodyParagraph =
      "Modern self-hosted editorial platforms combine PostgreSQL 17 with pgvector HNSW indexes and local neural embeddings to cluster breaking news stories in real time without sending private reading habits to third-party clouds. ";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(\`<!doctype html><html><head>
      <title>\${title}</title>
      <meta name="author" content="Alex Mercer" />
      <meta property="og:image" content="\${img}" />
      <meta property="article:published_time" content="\${nowIso}" />
    </head><body>
      <article>
        <h1>\${title}</h1>
        <img src="\${img}" alt="Hero" />
        <p>\${bodyParagraph.repeat(8)}</p>
      </article>
    </body></html>\`);
  }
  if (url.pathname === "/paywall-site") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(\`<!doctype html><html><head>
      <title>Fixture Financial Times</title>
      <link rel="alternate" type="application/rss+xml" href="\${base}/paywall-site/feed.xml" />
    </head><body><h1>Fixture Financial Times</h1></body></html>\`);
  }
  if (url.pathname === "/paywall-site/feed.xml") {
    res.writeHead(200, { "Content-Type": "application/rss+xml; charset=utf-8" });
    return res.end(\`<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <title>Fixture Financial Times</title>
        <link>\${base}/paywall-site</link>
        <item>
          <guid>pw-art-1</guid>
          <title>Global Semiconductor Supply Chains Shift Toward Melbourne</title>
          <link>\${base}/paywall-site/article-1</link>
          <pubDate>\${new Date().toUTCString()}</pubDate>
          <description>Subscribers only preview...</description>
        </item>
      </channel></rss>\`);
  }
  if (url.pathname === "/paywall-site/article-1") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(\`<!doctype html><html><head>
      <title>Global Semiconductor Supply Chains Shift Toward Melbourne</title>
      <script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script>
    </head><body><div class="paywall"><p>Subscribe to continue reading...</p></div></body></html>\`);
  }
  if (url.pathname === "/js-site") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(\`<!doctype html><html><head>
      <title>Fixture JS-Only Motorsport Wire</title>
    </head><body>
      <main id="app"></main>
      <script>
        setTimeout(() => {
          document.getElementById('app').innerHTML = \\\`
            <article data-broadsheet-article data-guid="js-art-1" data-published-at="\${nowIso}">
              <h2><a data-article-link href="\${base}/js-site/story-1">McLaren Unveils Papaya Aero Upgrade for Brisbane Demo</a></h2>
              <span data-author="Motorsport Desk">Motorsport Desk</span>
              <p data-summary>Client-side rendered motorsport report tested via Playwright shim.</p>
            </article>
          \\\`;
        }, 50);
      </script>
    </body></html>\`);
  }
  if (url.pathname === "/js-site/story-1") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(\`<!doctype html><html><head>
      <title>McLaren Unveils Papaya Aero Upgrade for Brisbane Demo</title>
    </head><body>
      <main id="story"></main>
      <script>
        document.getElementById('story').innerHTML = \\\`
          <article data-article-body>
            <h1>McLaren Unveils Papaya Aero Upgrade for Brisbane Demo</h1>
            <p>Engineers rolled out the updated rear wing package ahead of the weekend demonstration run. \${"Aerodynamic efficiency and downforce balance improved across medium-speed corners. ".repeat(12)}</p>
          </article>
        \\\`;
      </script>
    </body></html>\`);
  }
  res.writeHead(404);
  res.end("Not found");
});
server.listen(18080, "0.0.0.0", () => console.log("fixture ready"));
`;

function startFixtureContainer(runId) {
  const tmpFile = path.join(os.tmpdir(), `broadsheet-fixture-${runId}.mjs`);
  fs.writeFileSync(tmpFile, FIXTURE_SCRIPT, "utf8");
  const name = `broadsheet_e2e_fixture_${runId}`;
  execFileSync("docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    name,
    "--network",
    "n8n_n8n_backend",
    "--network-alias",
    "broadsheet-e2e.local",
    "-v",
    `${tmpFile}:/fixture.mjs:ro`,
    "node:22-alpine",
    "node",
    "/fixture.mjs",
  ]);
  return {
    baseUrl: "http://broadsheet-e2e.local:18080",
    stop: () => {
      try {
        execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
      } catch {}
      try {
        fs.unlinkSync(tmpFile);
      } catch {}
    },
  };
}

async function apiJson(path, token, init = {}) {
  const headers = { "Content-Type": "application/json", ...(init.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

function dockerExecApi(args) {
  return execFileSync("docker", ["exec", "n8n_broadsheet_api", "broadsheet-api", ...args], {
    encoding: "utf8",
  }).trim();
}

async function main() {
  const runId = crypto.randomBytes(4).toString("hex");
  const testUsername = `e2e_user_${runId}`;
  const fixture = startFixtureContainer(runId);
  const fixtureBase = fixture.baseUrl;
  await new Promise((r) => setTimeout(r, 800));
  let createdFeedIds = [];
  let token = null;

  try {
    console.log("1) Checking Caddy routing, .well-known, OpenAPI, and SPA assets...");
    const aasa = await fetch(`${BASE_ORIGIN}/.well-known/apple-app-site-association`, {
      redirect: "manual",
    });
    assert.equal(aasa.status, 200, "AASA must return 200 with zero redirects");
    assert.ok(aasa.headers.get("content-type")?.includes("application/json"));
    const aasaJson = await aasa.json();
    assert.ok(Array.isArray(aasaJson.webcredentials?.apps));

    const assetlinks = await fetch(`${BASE_ORIGIN}/.well-known/assetlinks.json`, {
      redirect: "manual",
    });
    assert.equal(assetlinks.status, 200);
    assert.ok(Array.isArray(await assetlinks.json()));

    const health = await apiJson("/healthz");
    assert.equal(health.status, 200);
    assert.equal(health.body.status, "ok");

    const openapi = await apiJson("/openapi.json");
    assert.equal(openapi.status, 200);
    assert.ok(openapi.body.paths["/api/v1/feed/today"], "OpenAPI must document /feed/today");
    assert.ok(openapi.body.paths["/api/v1/sync"], "OpenAPI must document /sync");

    const spaHtmlRes = await fetch(`${BASE_ORIGIN}/news/`);
    assert.equal(spaHtmlRes.status, 200);
    const spaHtml = await spaHtmlRes.text();
    assert.ok(spaHtml.includes("Broadsheet"), "SPA HTML should contain Broadsheet title");
    const assetMatch = spaHtml.match(/\/news\/assets\/[^"']+\.js/);
    assert.ok(assetMatch, "SPA HTML should reference /news/assets/*.js");
    const assetRes = await fetch(`${BASE_ORIGIN}${assetMatch[0]}`);
    assert.equal(assetRes.status, 200, "SPA JS bundle must load under /news/assets/");

    console.log("2) Checking CLI invite creation & WebAuthn passkey start endpoints...");
    const inviteUrl = dockerExecApi([
      "invite",
      "create",
      "--username",
      `invite_${runId}`,
      "--display-name",
      "E2E Tester",
      "--admin",
    ]);
    assert.ok(inviteUrl.includes("/news/register?token="), `Unexpected invite URL: ${inviteUrl}`);
    const inviteToken = new URL(inviteUrl).searchParams.get("token");
    assert.ok(inviteToken && inviteToken.length > 20);

    const regStart = await apiJson("/auth/passkey/register/start", null, {
      method: "POST",
      body: JSON.stringify({ invite_token: inviteToken }),
    });
    assert.equal(regStart.status, 200, `register/start failed: ${JSON.stringify(regStart.body)}`);
    assert.ok(regStart.body.challenge_id);
    assert.ok(
      regStart.body.public_key.publicKey.user.displayName.endsWith("(News)"),
      "WebAuthn displayName must include '(News)' suffix"
    );

    const loginStart = await apiJson("/auth/passkey/login/start", null, { method: "POST" });
    assert.equal(loginStart.status, 200);
    assert.ok(loginStart.body.challenge_id);

    const unauth = await apiJson("/auth/me");
    assert.equal(unauth.status, 401, "Unauthenticated /auth/me must return 401");

    const sessionJson = JSON.parse(
      dockerExecApi([
        "session",
        "create",
        "--username",
        testUsername,
        "--display-name",
        "E2E User",
        "--admin",
        "--device",
        "E2E Runner",
      ])
    );
    token = sessionJson.session_token;
    const me = await apiJson("/auth/me", token);
    assert.equal(me.status, 200);
    assert.equal(me.body.username, testUsername);

    console.log("3) Probing standard RSS, paywalled RSS, and JS-only Playwright shim sites...");
    const probeRss = await apiJson("/feeds/probe", token, {
      method: "POST",
      body: JSON.stringify({ url: `${fixtureBase}/rss-site` }),
    });
    assert.equal(probeRss.status, 200);
    assert.equal(probeRss.body.status, "ready");
    assert.equal(probeRss.body.logo_candidate?.kind, "inline_svg");

    const probePaywall = await apiJson("/feeds/probe", token, {
      method: "POST",
      body: JSON.stringify({ url: `${fixtureBase}/paywall-site` }),
    });
    assert.equal(probePaywall.status, 200);
    assert.equal(probePaywall.body.status, "paywalled_link_only");

    const probeJs = await apiJson("/feeds/probe", token, {
      method: "POST",
      body: JSON.stringify({ url: `${fixtureBase}/js-site` }),
    });
    assert.equal(probeJs.status, 200);
    assert.equal(probeJs.body.status, "needs_shim");

    console.log("4) Subscribing to all 3 feeds & running horizontal extraction + Stage 1 AI worker...");
    const subRss = await apiJson("/feeds", token, {
      method: "POST",
      body: JSON.stringify({
        site_url: probeRss.body.site_url,
        feed_url: probeRss.body.feed_url,
        title: probeRss.body.title,
        description: probeRss.body.description,
        status: probeRss.body.status,
        logo_candidate: probeRss.body.logo_candidate,
      }),
    });
    assert.equal(subRss.status, 200);
    createdFeedIds.push(subRss.body.feed_id);

    const subPaywall = await apiJson("/feeds", token, {
      method: "POST",
      body: JSON.stringify({
        site_url: probePaywall.body.site_url,
        feed_url: probePaywall.body.feed_url,
        title: probePaywall.body.title,
        status: probePaywall.body.status,
      }),
    });
    assert.equal(subPaywall.status, 200);
    createdFeedIds.push(subPaywall.body.feed_id);

    const subJs = await apiJson("/feeds", token, {
      method: "POST",
      body: JSON.stringify({
        site_url: probeJs.body.site_url,
        feed_url: null,
        title: probeJs.body.title,
        status: "needs_shim",
        shim_id: "js-article-list",
      }),
    });
    assert.equal(subJs.status, 200);
    createdFeedIds.push(subJs.body.feed_id);

    // Poll each feed explicitly, then run horizontal extraction & embeddings
    for (const fid of createdFeedIds) {
      const p = await apiJson(`/feeds/${fid}/poll`, token, { method: "POST" });
      assert.equal(p.status, 200, `Poll failed for ${fid}: ${JSON.stringify(p.body)}`);
    }

    // Wait for live background horizontal extractor + Stage 1 embedding workers to process fixture articles
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const check = await apiJson("/feed/chronological", token);
      const arts = check.body?.articles || [];
      const rssArtCheck = arts.find((a) => a.title.includes("Quantum-Resilient") && a.image_url);
      const jsArtCheck = arts.find((a) => a.title.includes("McLaren Unveils"));
      const pwArtCheck = arts.find((a) => a.title.includes("Semiconductor") && a.is_paywalled === true);
      if (rssArtCheck && jsArtCheck && pwArtCheck) {
        const jsDet = await apiJson(`/articles/${jsArtCheck.id}`, token);
        if (jsDet.body?.content_text?.includes("Aerodynamic efficiency")) break;
      }
    }

    const feedsList = await apiJson("/feeds", token);
    assert.equal(feedsList.status, 200);
    const rssFeedObj = feedsList.body.find((f) => f.feed_id === subRss.body.feed_id);
    assert.ok(rssFeedObj.logo_url, "RSS feed should have normalized logo_url");
    assert.equal(rssFeedObj.logo_format, "svg_current_color");

    const logoRes = await fetch(`${BASE_ORIGIN}${rssFeedObj.logo_url}`);
    assert.equal(logoRes.status, 200);
    assert.ok(logoRes.headers.get("cache-control")?.includes("immutable"));
    const logoSvg = await logoRes.text();
    assert.ok(logoSvg.includes('xmlns="http://www.w3.org/2000/svg"'), "Normalized SVG must include xmlns");
    assert.ok(logoSvg.includes("#ffffff") || logoSvg.includes("currentColor"), "Normalized SVG must be white/monochrome");
    assert.ok(!logoSvg.includes('width="240" height="60" fill="#ffffff"'), "Background rect should be stripped");

    const chrono = await apiJson("/feed/chronological", token);
    assert.equal(chrono.status, 200);
    assert.ok(chrono.body.articles.length >= 4, `Expected >=4 articles across 3 feeds, got ${chrono.body.articles.length}`);

    const rssArt = chrono.body.articles.find((a) => a.title.includes("Quantum-Resilient"));
    assert.ok(rssArt, "Expected RSS article");
    assert.ok(rssArt.image_url, "RSS article should have local WebP thumbnail");
    assert.equal(rssArt.hero_image_eligible, true, "1200x720 image should be hero_image_eligible");
    const thumbRes = await fetch(`${BASE_ORIGIN}${rssArt.image_url}`);
    assert.equal(thumbRes.status, 200);
    assert.ok(thumbRes.headers.get("cache-control")?.includes("immutable"));

    const jsArt = chrono.body.articles.find((a) => a.title.includes("McLaren Unveils"));
    assert.ok(jsArt, "Expected Playwright-shimmed JS-only article");
    const jsDetail = await apiJson(`/articles/${jsArt.id}`, token);
    assert.equal(jsDetail.status, 200);
    assert.ok(jsDetail.body.content_text?.includes("Aerodynamic efficiency"));

    const pwArt = chrono.body.articles.find((a) => a.title.includes("Semiconductor"));
    assert.ok(pwArt, "Expected paywalled article");
    assert.equal(pwArt.is_paywalled, true);

    console.log("5) Testing idempotent sync/events, preference memory, Today composer, delta sync, and hybrid search...");
    const ev1 = crypto.randomUUID();
    const ev2 = crypto.randomUUID();
    const batch = [
      {
        event_id: ev1,
        article_id: rssArt.id,
        occurred_at: new Date().toISOString(),
        type: "read_progress",
        dwell_seconds_delta: 90,
        max_scroll_depth: 0.92,
      },
      {
        event_id: ev2,
        article_id: rssArt.id,
        occurred_at: new Date().toISOString(),
        type: "bookmark",
      },
    ];
    const firstSync = await apiJson("/sync/events", token, {
      method: "POST",
      body: JSON.stringify({ events: batch }),
    });
    assert.equal(firstSync.status, 200);
    assert.equal(firstSync.body.accepted, 2);
    assert.equal(firstSync.body.duplicates_skipped, 0);

    const dupSync = await apiJson("/sync/events", token, {
      method: "POST",
      body: JSON.stringify({ events: batch }),
    });
    assert.equal(dupSync.status, 200);
    assert.equal(dupSync.body.accepted, 0);
    assert.equal(dupSync.body.duplicates_skipped, 2);

    const memory = await apiJson("/profile/memory", token);
    assert.equal(memory.status, 200);
    assert.ok(memory.body.affinities.length > 0, "Layer 2 affinities should be populated");

    const dossierPatch = await apiJson("/profile/memory/dossier", token, {
      method: "PATCH",
      body: JSON.stringify({
        dossier: {
          core_interests: ["PostgreSQL", "Rust", "Formula 1"],
          editorial_note: "Prefer deep engineering pieces.",
        },
      }),
    });
    assert.equal(dossierPatch.status, 200);
    assert.deepEqual(dossierPatch.body.dossier.core_interests, ["PostgreSQL", "Rust", "Formula 1"]);

    const today = await apiJson("/feed/today", token);
    assert.equal(today.status, 200);
    assert.ok(today.body.blocks.length >= 1, "Today feed should compose magazine blocks");

    const delta1 = await apiJson("/sync?limit=200", token);
    assert.equal(delta1.status, 200);
    assert.ok(delta1.body.next_cursor);
    assert.ok(delta1.body.articles.length >= 4);
    assert.ok(delta1.body.states.some((s) => s.article_id === rssArt.id && s.bookmarked_at));

    const delta2 = await apiJson(`/sync?cursor=${encodeURIComponent(delta1.body.next_cursor)}`, token);
    assert.equal(delta2.status, 200);
    assert.equal(delta2.body.articles.length, 0);

    const search = await apiJson("/search?q=pgvector+homelabs", token);
    assert.equal(search.status, 200);
    assert.ok(
      search.body.articles.some((a) => a.id === rssArt.id),
      "Hybrid search should return matching article"
    );

    console.log("6) Checking Admin dashboard overview and invite endpoints...");
    const unauthAdmin = await apiJson("/admin/overview");
    assert.equal(unauthAdmin.status, 401, "Unauthenticated /admin/overview must return 401");

    const adminOverview = await apiJson("/admin/overview", token);
    assert.equal(adminOverview.status, 200, `Admin overview failed: ${JSON.stringify(adminOverview.body)}`);
    assert.ok(typeof adminOverview.body.queues?.feed_total === "number", "Admin overview should report queue summary");
    assert.ok(typeof adminOverview.body.queues?.stage2_pending === "number");
    assert.ok(Array.isArray(adminOverview.body.feeds), "Admin overview should include feeds schedule list");
    assert.ok(Array.isArray(adminOverview.body.rate_limits), "Admin overview should include domain rate limits");
    assert.ok(typeof adminOverview.body.extractor_reachable === "boolean");
    assert.ok(typeof adminOverview.body.lm_studio_reachable === "boolean");

    console.log("ALL BROADSHEET E2E TESTS PASSED!");
  } finally {
    // Cleanup test feeds & user
    if (token) {
      for (const fid of createdFeedIds) {
        await apiJson(`/feeds/${fid}`, token, { method: "DELETE" }).catch(() => {});
      }
    }
    try {
      execFileSync("docker", [
        "exec",
        "n8n_postgres",
        "sh",
        "-c",
        `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM broadsheet_users WHERE username = '${testUsername}'; DELETE FROM broadsheet_invite_tokens WHERE username = 'invite_${runId}'; DELETE FROM broadsheet_domain_rate_limits WHERE domain = 'broadsheet-e2e.local';"`,
      ]);
    } catch {
      // ignore cleanup error
    }
    fixture.stop();
  }
}

main().catch((err) => {
  console.error("E2E TEST FAILED:", err);
  process.exit(1);
});
