import {
  AlertCircle,
  Check,
  CheckCircle2,
  FolderPlus,
  Globe,
  ListPlus,
  Loader2,
  Lock,
  Rss,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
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

const PROBE_STEPS = [
  "Connecting to website & reading page metadata",
  "Scanning for RSS, Atom, and JSON feeds",
  "Checking registered Playwright shims & paywalls",
  "Extracting publisher logo & preview",
];

function canSubscribeProbe(p: ProbeResponse): boolean {
  return (
    p.status === "ready" ||
    p.status === "paywalled_link_only" ||
    (p.status === "needs_shim" && Boolean(p.suggested_shim_id))
  );
}

function getDisplayHost(rawUrl: string): string {
  try {
    return new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`).hostname.replace(
      /^www\./i,
      ""
    );
  } catch {
    return rawUrl;
  }
}

function getStatusMeta(p: ProbeResponse): {
  label: string;
  tone: "positive" | "warn" | "negative";
  icon: React.ReactNode;
} {
  if (p.status === "ready") {
    return {
      label: "RSS / Atom Ready",
      tone: "positive",
      icon: <Rss size={13} />,
    };
  }
  if (p.status === "paywalled_link_only") {
    return {
      label: "Paywalled · Link-Only",
      tone: "warn",
      icon: <Lock size={13} />,
    };
  }
  if (p.status === "needs_shim" && p.suggested_shim_id) {
    return {
      label: `Shim Ready · ${p.suggested_shim_id}`,
      tone: "positive",
      icon: <Sparkles size={13} />,
    };
  }
  if (p.status === "needs_shim") {
    return {
      label: "Needs Custom Shim",
      tone: "negative",
      icon: <Wrench size={13} />,
    };
  }
  return {
    label: "Unavailable",
    tone: "negative",
    icon: <AlertCircle size={13} />,
  };
}

export const AddFeedModal: React.FC<Props> = ({ onClose, onSubscribed }) => {
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const [probing, setProbing] = useState(false);
  const [probeStep, setProbeStep] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [subscribing, setSubscribing] = useState(false);
  const [subscribedSuccess, setSubscribedSuccess] = useState(false);
  const [probe, setProbe] = useState<ProbeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const probeRunRef = useRef(0);

  // Bulk import state
  const [bulkText, setBulkText] = useState("");
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ done: 0, total: 0 });

  // Animate probe steps and elapsed timer while probing
  useEffect(() => {
    if (!probing) return;
    const start = Date.now();
    setProbeStep(0);
    setElapsedMs(0);

    const timer = window.setInterval(() => {
      const ms = Date.now() - start;
      setElapsedMs(ms);
      if (ms > 4500) setProbeStep(3);
      else if (ms > 2400) setProbeStep(2);
      else if (ms > 900) setProbeStep(1);
    }, 100);

    return () => window.clearInterval(timer);
  }, [probing]);

  const handleProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = url.trim();
    if (!target) return;
    const runId = ++probeRunRef.current;
    setProbing(true);
    setSubscribedSuccess(false);
    setError(null);
    setProbe(null);
    try {
      const res = await api.probeFeed(target);
      if (probeRunRef.current !== runId) return;
      setProbe(res);
    } catch (err) {
      if (probeRunRef.current !== runId) return;
      setError(err instanceof Error ? err.message : "Probe failed");
    } finally {
      if (probeRunRef.current === runId) {
        setProbing(false);
      }
    }
  };

  const handleCancelProbe = () => {
    probeRunRef.current += 1;
    setProbing(false);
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
      setSubscribedSuccess(true);
      onSubscribed();
      window.setTimeout(() => {
        onClose();
      }, 650);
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
    setBulkProgress({ done: 0, total: urls.length });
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
      setBulkProgress({ done: i + 1, total: urls.length });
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
  const statusMeta = probe ? getStatusMeta(probe) : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel add-feed-modal" onClick={(e) => e.stopPropagation()}>
        <div className="add-feed-header">
          <div>
            <h2 style={{ margin: 0, fontFamily: "var(--serif)", fontSize: "1.45rem" }}>
              Add Publication
            </h2>
            <p style={{ margin: "4px 0 0", fontSize: "0.84rem", color: "var(--text-muted)" }}>
              Auto-discovers RSS/Atom feeds, Playwright shims, logos, and paywalls.
            </p>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="nav-tabs" style={{ marginBottom: 16, width: "fit-content" }}>
          <button
            type="button"
            className={`nav-tab ${mode === "single" ? "active" : ""}`}
            onClick={() => setMode("single")}
          >
            <Globe size={14} /> Single Site
          </button>
          <button
            type="button"
            className={`nav-tab ${mode === "bulk" ? "active" : ""}`}
            onClick={() => setMode("bulk")}
          >
            <ListPlus size={14} /> Bulk Import
          </button>
        </div>

        {error && (
          <div className="probe-error-banner">
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, marginBottom: 2 }}>Could not probe website</div>
              <div style={{ fontSize: "0.82rem", opacity: 0.92 }}>{error}</div>
            </div>
          </div>
        )}

        {mode === "single" ? (
          <>
            <form onSubmit={handleProbe} className="probe-form">
              <div className="probe-input-wrap">
                <Globe size={16} color="var(--text-muted)" />
                <input
                  className="probe-input"
                  type="text"
                  placeholder="https://arstechnica.com or any publication URL…"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={probing}
                  autoFocus
                  required
                />
              </div>
              {probing ? (
                <button type="button" className="btn" onClick={handleCancelProbe}>
                  Cancel
                </button>
              ) : (
                <button className="btn btn-primary" type="submit" disabled={!url.trim()}>
                  <Sparkles size={15} />
                  Discover
                </button>
              )}
            </form>

            {probing && (
              <div className="probe-scanner" role="status" aria-live="polite">
                <div className="probe-scanner-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Loader2 size={18} className="spin" color="var(--accent)" />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: "0.94rem" }}>
                        Probing {getDisplayHost(url)}…
                      </div>
                      <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                        Inspecting feed links, shims, and publisher branding
                      </div>
                    </div>
                  </div>
                  <span className="probe-timer">{(elapsedMs / 1000).toFixed(1)}s</span>
                </div>

                <div className="probe-progress-track">
                  <div
                    className="probe-progress-bar"
                    style={{ width: `${Math.min(94, 18 + probeStep * 24)}%` }}
                  />
                </div>

                <ul className="probe-steps">
                  {PROBE_STEPS.map((label, idx) => {
                    const done = idx < probeStep;
                    const active = idx === probeStep;
                    return (
                      <li
                        key={label}
                        className={`probe-step ${done ? "done" : active ? "active" : ""}`}
                      >
                        <span className="probe-step-dot">
                          {done ? (
                            <Check size={12} />
                          ) : active ? (
                            <Loader2 size={12} className="spin" />
                          ) : (
                            <span className="probe-dot-idle" />
                          )}
                        </span>
                        <span>{label}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {probe && !probing && statusMeta && (
              <div className="probe-result-card">
                <div className="probe-result-banner">
                  <div className="probe-logo-badge">
                    {probe.logo_candidate?.image_url ? (
                      <img
                        src={probe.logo_candidate.image_url}
                        alt={probe.title}
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <span className="probe-logo-monogram">
                        {(probe.title || getDisplayHost(probe.site_url)).slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="probe-result-title">{probe.title}</div>
                    <div className="probe-result-host">{getDisplayHost(probe.site_url)}</div>
                  </div>
                  <span className={`probe-status-pill tone-${statusMeta.tone}`}>
                    {statusMeta.icon}
                    {statusMeta.label}
                  </span>
                </div>

                <div className="probe-result-body">
                  {probe.description && (
                    <p className="probe-result-desc">{probe.description}</p>
                  )}

                  <div className="probe-diagnostics">{probe.diagnostics}</div>

                  {probe.feed_url && (
                    <div className="probe-meta-row">
                      <Rss size={13} color="var(--text-muted)" />
                      <code>{probe.feed_url}</code>
                    </div>
                  )}

                  {canSubscribeProbe(probe) && (
                    <div className="probe-subscribe-row">
                      <div className="probe-folder-wrap">
                        <FolderPlus size={14} color="var(--text-muted)" />
                        <input
                          className="probe-folder-input"
                          placeholder="Folder (optional, e.g. Tech, Motorsport)"
                          value={folder}
                          onChange={(e) => setFolder(e.target.value)}
                          disabled={subscribing || subscribedSuccess}
                        />
                      </div>
                      <button
                        type="button"
                        className={`btn ${subscribedSuccess ? "btn-primary" : "btn-accent"}`}
                        onClick={handleSubscribe}
                        disabled={subscribing || subscribedSuccess}
                      >
                        {subscribedSuccess ? (
                          <>
                            <CheckCircle2 size={15} /> Subscribed!
                          </>
                        ) : subscribing ? (
                          <>
                            <Loader2 size={15} className="spin" /> Subscribing…
                          </>
                        ) : (
                          <>
                            <CheckCircle2 size={15} /> Subscribe
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginTop: 0 }}>
              Paste multiple website or feed URLs (one per line). Broadsheet probes each site to
              auto-discover RSS/Atom feeds, paywalls, or registered Playwright shims.
            </p>
            <form onSubmit={handleBulkProbe} style={{ marginBottom: 14 }}>
              <textarea
                className="input"
                rows={5}
                placeholder={
                  "https://arstechnica.com/\nhttps://www.abc.net.au/news\nhttps://www.theregister.com/\nhttps://au.puma.com/au/en/sports/motorsport/mclaren-racing"
                }
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                disabled={bulkBusy}
              />
              <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  className="input"
                  style={{ maxWidth: 220 }}
                  placeholder="Optional folder for all"
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  disabled={bulkBusy}
                />
                <button className="btn btn-primary" type="submit" disabled={bulkBusy || !bulkText.trim()}>
                  {bulkBusy ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
                  {bulkBusy
                    ? `Probing ${bulkProgress.done}/${bulkProgress.total}…`
                    : "Discover All"}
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

            {bulkProgress.total > 0 && bulkBusy && (
              <div className="probe-progress-track" style={{ marginBottom: 12 }}>
                <div
                  className="probe-progress-bar"
                  style={{
                    width: `${Math.max(8, Math.round((bulkProgress.done / bulkProgress.total) * 100))}%`,
                  }}
                />
              </div>
            )}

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
                        <strong>{row.probe?.title || getDisplayHost(row.inputUrl)}</strong>
                        {row.state === "probing" && (
                          <span className="badge" style={{ gap: 5 }}>
                            <Loader2 size={11} className="spin" /> probing…
                          </span>
                        )}
                        {row.state === "subscribed" && (
                          <span
                            className="badge"
                            style={{ background: "var(--positive-soft)", color: "var(--positive-text)" }}
                          >
                            subscribed
                          </span>
                        )}
                        {row.probe && row.state !== "subscribed" && (
                          <span className="badge">{getStatusMeta(row.probe).label}</span>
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
