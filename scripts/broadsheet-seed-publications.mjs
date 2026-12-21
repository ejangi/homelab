#!/usr/bin/env node
/**
 * Seeds a Broadsheet user account with the operator's publication list (probing each
 * website via broadsheet-extractor) and optional Layer 2 topic affinities.
 *
 * Usage:
 *   BROADSHEET_TOKEN=<bearer_token> node scripts/broadsheet-seed-publications.mjs
 *
 * Optional:
 *   BROADSHEET_ORIGIN=https://localhost:8080 (defaults to https://localhost:8080)
 */

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const ORIGIN = process.env.BROADSHEET_ORIGIN || "https://localhost:8080";
const TOKEN = process.env.BROADSHEET_TOKEN;

if (!TOKEN) {
  console.error("Set BROADSHEET_TOKEN=<session_token> before running.");
  process.exit(1);
}

const PUBLICATIONS = [
  { name: "ABC News", url: "https://www.abc.net.au/news/feed/51120/rss.xml", folder: "Australia" },
  { name: "Ars Technica", url: "https://arstechnica.com/", folder: "Tech" },
  { name: "Big Think", url: "https://bigthink.com/feed/all", folder: "Science" },
  { name: "Bloomberg", url: "https://www.bloomberg.com/", folder: "Business" },
  { name: "CarExpert.com.au", url: "https://www.carexpert.com.au/feed", folder: "Motoring" },
  { name: "Gear Patrol", url: "https://www.gearpatrol.com/", folder: "Gear" },
  { name: "Guitar World", url: "https://www.guitarworld.com/feeds/all", folder: "Music" },
  { name: "Harvard Business Review", url: "https://hbr.org/", folder: "Business" },
  { name: "iTnews", url: "https://www.itnews.com.au/RSS/rss.ashx", folder: "Tech" },
  { name: "McKinsey Insights", url: "https://www.mckinsey.com/featured-insights", folder: "Business" },
  { name: "Mountain Bike Rider", url: "https://www.mbr.co.uk/feed", folder: "Cycling" },
  { name: "PCMag AU", url: "https://au.pcmag.com/", folder: "Tech" },
  { name: "Polygon", url: "https://www.polygon.com/", folder: "Gaming" },
  { name: "Popular Mechanics", url: "https://www.popularmechanics.com/", folder: "Science" },
  { name: "Popular Science", url: "https://www.popsci.com/", folder: "Science" },
  { name: "Premier Guitar", url: "https://www.premierguitar.com/", folder: "Music" },
  { name: "Production Expert", url: "https://www.production-expert.com/", folder: "Music" },
  { name: "Rolling Stone AU/NZ", url: "https://au.rollingstone.com/", folder: "Music" },
  { name: "Sound On Sound", url: "https://www.soundonsound.com/", folder: "Music" },
  { name: "TechCrunch", url: "https://techcrunch.com/", folder: "Tech" },
  { name: "The Register", url: "https://www.theregister.com/", folder: "Tech" },
  { name: "The Verge", url: "https://www.theverge.com/", folder: "Tech" },
  { name: "Vox", url: "https://www.vox.com/", folder: "News" },
  { name: "WIRED", url: "https://www.wired.com/", folder: "Tech" },
  { name: "ZDNET", url: "https://www.zdnet.com/", folder: "Tech" },
  { name: "NASA", url: "https://www.nasa.gov/rss/dyn/breaking_news.rss", folder: "Space" },
];

async function api(path, body) {
  const res = await fetch(`${ORIGIN}/news/api/v1${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

for (const pub of PUBLICATIONS) {
  process.stdout.write(`Probing ${pub.name} (${pub.url})... `);
  const probe = await api("/feeds/probe", { url: pub.url });
  if (!probe.ok) {
    console.log(`FAILED (${probe.status})`);
    continue;
  }
  const p = probe.data;
  if (p.status === "error" && !p.suggested_shim_id) {
    console.log(`SKIP (${p.diagnostics})`);
    continue;
  }
  const sub = await api("/feeds", {
    site_url: p.site_url,
    feed_url: p.feed_url,
    title: p.title || pub.name,
    description: p.description,
    status: p.status,
    shim_id: p.suggested_shim_id,
    folder: pub.folder,
    logo_candidate: p.logo_candidate,
  });
  console.log(sub.ok ? `SUBSCRIBED [${p.status}]` : `SUBSCRIBE FAILED (${sub.status})`);
}
