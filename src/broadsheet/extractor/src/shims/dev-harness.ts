import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { getShimById } from "./registry.js";

const FIXTURES_ROOT = path.resolve(process.cwd(), "fixtures");
const DEFAULT_UA =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

interface SnapshotMeta {
  shimId: string;
  url: string;
  finalUrl: string;
  status: number;
  capturedAt: string;
  title: string;
  htmlBytes: number;
}

async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled"],
  });
}

async function captureSnapshot(shimId: string, url: string) {
  const dir = path.join(FIXTURES_ROOT, shimId);
  fs.mkdirSync(dir, { recursive: true });
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({
      userAgent: DEFAULT_UA,
      viewport: { width: 1440, height: 900 },
      locale: "en-AU",
    });
    const page = await context.newPage();
    let status = 0;
    try {
      const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 35_000 });
      status = resp?.status() ?? 0;
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(1500);
    } catch (err) {
      console.error(`[${shimId}] navigation warning: ${err instanceof Error ? err.message : String(err)}`);
    }
    const html = await page.content();
    const title = await page.title().catch(() => "");
    const finalUrl = page.url() || url;
    fs.writeFileSync(path.join(dir, "list.html"), html, "utf8");
    const meta: SnapshotMeta = {
      shimId,
      url,
      finalUrl,
      status,
      capturedAt: new Date().toISOString(),
      title,
      htmlBytes: Buffer.byteLength(html, "utf8"),
    };
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
    console.log(JSON.stringify(meta));
    await context.close();
  } finally {
    await browser.close();
  }
}

/**
 * Wraps a Browser so any `newContext()` automatically intercepts requests for the
 * snapshot URL and serves the saved local HTML with zero outbound network calls.
 */
function createOfflineBrowserProxy(browser: Browser, snapshotUrl: string, html: string): Browser {
  return new Proxy(browser, {
    get(target, prop, receiver) {
      if (prop === "newContext") {
        return async (...args: Parameters<Browser["newContext"]>): Promise<BrowserContext> => {
          const ctx = await target.newContext(...args);
          await ctx.route("**/*", async (route) => {
            const req = route.request();
            if (req.resourceType() === "document") {
              await route.fulfill({
                status: 200,
                contentType: "text/html; charset=utf-8",
                body: html,
              });
            } else {
              await route.abort();
            }
          });
          return ctx;
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

async function testLocal(shimId: string, fixtureOverride?: string, urlOverride?: string) {
  const shim = getShimById(shimId);
  if (!shim) {
    throw new Error(`Unknown shim '${shimId}' in registry`);
  }
  const dir = path.join(FIXTURES_ROOT, fixtureOverride || shimId);
  const metaPath = path.join(dir, "meta.json");
  const htmlPath = path.join(dir, "list.html");
  if (!fs.existsSync(metaPath) || !fs.existsSync(htmlPath)) {
    throw new Error(`No snapshot found in ${dir}. Run 'snapshot' first.`);
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SnapshotMeta;
  const html = fs.readFileSync(htmlPath, "utf8");
  const targetUrl = urlOverride || meta.finalUrl || meta.url;

  // Intercept global fetch as well so fetchMode: "http" shims run 100% offline against the snapshot
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(html, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    })) as typeof fetch;

  const browser = await launchBrowser();
  try {
    const offlineBrowser = createOfflineBrowserProxy(browser, targetUrl, html);
    const items = await shim.discoverItems(targetUrl, offlineBrowser);
    console.log(
      JSON.stringify(
        {
          mode: "test-local",
          shimId,
          fixture: fixtureOverride || shimId,
          url: targetUrl,
          itemCount: items.length,
          sample: items.slice(0, 2),
        },
        null,
        2
      )
    );
    if (items.length === 0) {
      process.exitCode = 1;
    }
  } finally {
    globalThis.fetch = origFetch;
    await browser.close();
  }
}

async function validateLive(shimId: string, url: string) {
  const shim = getShimById(shimId);
  if (!shim) {
    throw new Error(`Unknown shim '${shimId}' in registry`);
  }
  const browser = await launchBrowser();
  try {
    const items = await shim.discoverItems(url, browser);
    console.log(
      JSON.stringify(
        {
          mode: "validate-live",
          shimId,
          url,
          itemCount: items.length,
          sample: items.slice(0, 3),
        },
        null,
        2
      )
    );
    if (items.length === 0) {
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  const [cmd, shimId, url, extra] = process.argv.slice(2);
  if (cmd === "snapshot" && shimId && url) {
    await captureSnapshot(shimId, url);
  } else if (cmd === "test-local" && shimId) {
    await testLocal(shimId, url, extra);
  } else if (cmd === "validate-live" && shimId && url) {
    await validateLive(shimId, url);
  } else {
    console.error(
      "Usage:\n  node dist/shims/dev-harness.js snapshot <shim-id> <url>\n  node dist/shims/dev-harness.js test-local <shim-id> [fixture] [url-override]\n  node dist/shims/dev-harness.js validate-live <shim-id> <url>"
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
