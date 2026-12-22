import { CheckCircle2, Globe, ListPlus, Loader2, X } from "lucide-react";
import React, { useState } from "react";
import { api, type ProbeResponse } from "../api/client";

interface Props {
  onClose: () => void;
  onSubscribed: () => void;
}

interface BulkRow {
  inputUrl: string;
  state: "pending" | "probing" | "probed" | "subscribed" | "error";
  probe?: ProbeResponse;
  selected: boolean;
  error?: string;
}

function canSubscribeProbe(p: ProbeResponse): boolean {
  return (
    p.status === "ready" ||
    p.status === "paywalled_link_only" ||
    (p.status === "needs_shim" && Boolean(p.suggested_shim_id))
  );
}

export const AddFeedModal: React.FC<Props> = ({ onClose, onSubscribed }) => {
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const [probing, setProbing] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [probe, setProbe] = useState<ProbeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Bulk import state
  const [bulkText, setBulkText] = useState("");
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  const handleProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setProbing(true);
    setError(null);
    setProbe(null);
    try {
      const res = await api.probeFeed(url.trim());
      setProbe(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const handleSubscribe = async () => {
    if (!probe) return;
    setSubscribing(true);
    setError(null);
    try {
      await api.createFeed({
        site_url: probe.site_url,
        feed_url: probe.feed_url,
        title: probe.title,
        description: probe.description,
        status: probe.status,
        shim_id: probe.suggested_shim_id,
        folder: folder.trim() || undefined,
        logo_candidate: probe.logo_candidate,
      });
      onSubscribed();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Subscription failed");
    } finally {
      setSubscribing(false);
    }
  };

  const handleBulkProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    const urls = Array.from(
      new Set(
        bulkText
          .split(/[\r\n,]+/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && !s.startsWith("#"))
      )
    );
    if (urls.length === 0) return;

    const initial: BulkRow[] = urls.map((u) => ({
      inputUrl: u,
      state: "pending",
      selected: false,
    }));
    setBulkRows(initial);
    setBulkBusy(true);
    setError(null);

    for (let i = 0; i < urls.length; i++) {
      setBulkRows((prev) =>
        prev.map((row, idx) => (idx === i ? { ...row, state: "probing" } : row))
      );
      try {
        const res = await api.probeFeed(urls[i]);
        const selectable = canSubscribeProbe(res);
        setBulkRows((prev) =>
          prev.map((row, idx) =>
            idx === i
              ? { ...row, state: "probed", probe: res, selected: selectable }
              : row
          )
        );
      } catch (err) {
        setBulkRows((prev) =>
          prev.map((row, idx) =>
            idx === i
              ? {
                  ...row,
                  state: "error",
                  selected: false,
                  error: err instanceof Error ? err.message : "Probe failed",
                }
              : row
          )
        );
      }
    }
    setBulkBusy(false);
  };

  const handleBulkSubscribe = async () => {
    setBulkBusy(true);
    let anySubscribed = false;
    for (let i = 0; i < bulkRows.length; i++) {
      const row = bulkRows[i];
      if (!row.selected || !row.probe || row.state === "subscribed") continue;
      try {
        await api.createFeed({
          site_url: row.probe.site_url,
          feed_url: row.probe.feed_url,
          title: row.probe.title,
          description: row.probe.description,
          status: row.probe.status,
          shim_id: row.probe.suggested_shim_id,
          folder: folder.trim() || undefined,
          logo_candidate: row.probe.logo_candidate,
        });
        anySubscribed = true;
        setBulkRows((prev) =>
          prev.map((r, idx) => (idx === i ? { ...r, state: "subscribed" } : r))
        );
      } catch (err) {
        setBulkRows((prev) =>
          prev.map((r, idx) =>
            idx === i
              ? {
                  ...r,
                  state: "error",
                  error: err instanceof Error ? err.message : "Subscribe failed",
                }
              : r
          )
        );
      }
    }
    setBulkBusy(false);
    if (anySubscribed) {
      onSubscribed();
    }
  };

  const selectedCount = bulkRows.filter(
    (r) => r.selected && r.probe && r.state !== "subscribed"
  ).length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 14,
          }}
        >
          <h2 style={{ margin: 0, fontFamily: "var(--serif)" }}>Add Publication or Website</h2>
          <button className="btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="nav-tabs" style={{ marginBottom: 16, width: "fit-content" }}>
          <button
            className={`nav-tab ${mode === "single" ? "active" : ""}`}
            onClick={() => setMode("single")}
          >
            <Globe size={14} /> Single Site
          </button>
          <button
            className={`nav-tab ${mode === "bulk" ? "active" : ""}`}
            onClick={() => setMode("bulk")}
          >
            <ListPlus size={14} /> Bulk Import
          </button>
        </div>

        {error && (
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--negative-soft)",
              color: "var(--negative-text)",
              marginBottom: 12,
            }}
          >
            {error}
          </div>
        )}

        {mode === "single" ? (
          <>
            <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginTop: 0 }}>
              Paste a regular website URL (e.g. <code>https://arstechnica.com</code>) or a direct
              RSS/Atom URL. Broadsheet automatically detects feeds, paywalls, and Playwright shims.
            </p>
            <form onSubmit={handleProbe} style={{ display: "flex", gap: 8, marginBottom: 16 }}>
              <input
                className="input"
                type="text"
                placeholder="https://arstechnica.com or https://au.puma.com/..."
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                required
              />
              <button className="btn btn-primary" type="submit" disabled={probing}>
                {probing ? <Loader2 size={15} /> : <Globe size={15} />}
                Probe
              </button>
            </form>

            {probe && (
              <div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 8,
                  }}
                >
                  <strong style={{ fontSize: "1.05rem" }}>{probe.title}</strong>
                  <span className="badge">{probe.status}</span>
                </div>
                <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", margin: "0 0 10px" }}>
                  {probe.diagnostics}
                </p>
                {probe.feed_url && (
                  <div style={{ fontSize: "0.8rem", marginBottom: 8, wordBreak: "break-all" }}>
                    <strong>Feed URL:</strong> {probe.feed_url}
                  </div>
                )}
                {probe.suggested_shim_id && (
                  <div style={{ fontSize: "0.8rem", marginBottom: 8 }}>
                    <strong>Playwright Shim:</strong> <code>{probe.suggested_shim_id}</code>
                  </div>
                )}
                <div style={{ marginTop: 12, marginBottom: 14 }}>
                  <label style={{ display: "block", fontSize: "0.8rem", marginBottom: 4 }}>
                    Folder (optional)
                  </label>
                  <input
                    className="input"
                    placeholder="e.g. Tech, Sports, Audio"
                    value={folder}
                    onChange={(e) => setFolder(e.target.value)}
                  />
                </div>
                <button
                  className="btn btn-accent"
                  onClick={handleSubscribe}
                  disabled={subscribing || !canSubscribeProbe(probe)}
                >
                  <CheckCircle2 size={15} />
                  {subscribing
                    ? "Subscribing…"
                    : canSubscribeProbe(probe)
                      ? "Subscribe"
                      : "Cannot subscribe (no feed or shim yet)"}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginTop: 0 }}>
              Paste multiple website or feed URLs (one per line). Broadsheet will probe each one to
              auto-discover RSS/Atom feeds, detect paywalls, or flag sites needing a shim.
            </p>
            <form onSubmit={handleBulkProbe} style={{ marginBottom: 14 }}>
              <textarea
                className="input"
                rows={6}
                placeholder={
                  "https://arstechnica.com/\nhttps://www.abc.net.au/news\nhttps://www.theregister.com/\nhttps://au.puma.com/au/en/sports/motorsport/mclaren-racing"
                }
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                disabled={bulkBusy}
              />
              <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
                <input
                  className="input"
                  style={{ maxWidth: 220 }}
                  placeholder="Optional folder for all"
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  disabled={bulkBusy}
                />
                <button className="btn btn-primary" type="submit" disabled={bulkBusy}>
                  {bulkBusy ? <Loader2 size={15} /> : <Globe size={15} />}
                  Probe All
                </button>
                {selectedCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-accent"
                    onClick={handleBulkSubscribe}
                    disabled={bulkBusy}
                  >
                    <CheckCircle2 size={15} />
                    Subscribe Selected ({selectedCount})
                  </button>
                )}
              </div>
            </form>

            {bulkRows.length > 0 && (
              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  maxHeight: 280,
                  overflowY: "auto",
                }}
              >
                {bulkRows.map((row, idx) => (
                  <div
                    key={row.inputUrl}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 10,
                      padding: "10px 14px",
                      borderBottom: "1px solid var(--border)",
                      fontSize: "0.84rem",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={row.selected}
                      disabled={
                        bulkBusy ||
                        !row.probe ||
                        !canSubscribeProbe(row.probe) ||
                        row.state === "subscribed"
                      }
                      onChange={(e) =>
                        setBulkRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, selected: e.target.checked } : r
                          )
                        )
                      }
                      style={{ marginTop: 3 }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong>{row.probe?.title || row.inputUrl}</strong>
                        {row.state === "probing" && <span className="badge">probing…</span>}
                        {row.state === "subscribed" && (
                          <span className="badge" style={{ background: "var(--positive-soft)", color: "var(--positive-text)" }}>
                            subscribed
                          </span>
                        )}
                        {row.probe && row.state !== "subscribed" && (
                          <span className="badge">{row.probe.status}</span>
                        )}
                        {row.probe?.suggested_shim_id && (
                          <span className="badge">shim:{row.probe.suggested_shim_id}</span>
                        )}
                      </div>
                      <div style={{ color: "var(--text-muted)", fontSize: "0.78rem", marginTop: 2 }}>
                        {row.error || row.probe?.diagnostics || row.inputUrl}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
