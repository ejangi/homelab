export interface SplitBroadsheetParamsResult {
  cleanUrl: string;
  params: Record<string, string>;
  entries: Array<[string, string]>;
}

/**
 * Extracts Broadsheet-only `bs_*` query parameters from a URL and returns a
 * cleaned URL with those parameters stripped so they are never sent to the
 * target website.
 */
export function splitBroadsheetParams(rawUrl: string): SplitBroadsheetParamsResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { cleanUrl: rawUrl, params: {}, entries: [] };
  }

  const params: Record<string, string> = {};
  const entries: Array<[string, string]> = [];
  const keysToDelete: string[] = [];

  for (const [key, value] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower.startsWith("bs_")) {
      params[lower] = value;
      entries.push([lower, value]);
      keysToDelete.push(key);
    }
  }

  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }

  return {
    cleanUrl: parsed.toString(),
    params,
    entries,
  };
}

export function attachBroadsheetParams(
  rawUrl: string,
  entries: Array<[string, string]>
): string {
  if (entries.length === 0) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    for (const [key, value] of entries) {
      parsed.searchParams.set(key, value);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function parseCsvParam(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a case-insensitive matcher for a user-supplied term where hyphens and
 * spaces are treated flexibly (e.g. `cross-body` matches `crossbody`,
 * `cross-body`, and `cross body`).
 */
export function buildFlexibleTermRegex(term: string): RegExp {
  const parts = term
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .map(escapeRegExp);
  if (parts.length === 0) return /$^/;
  return new RegExp(parts.join("[\\s-]?"), "i");
}
