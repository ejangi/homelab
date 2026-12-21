import { CheckCircle2, Globe, Loader2, X } from "lucide-react";
import React, { useState } from "react";
import { api, type ProbeResponse } from "../api/client";

interface Props {
  onClose: () => void;
  onSubscribed: () => void;
}

export const AddFeedModal: React.FC<Props> = ({ onClose, onSubscribed }) => {
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const [probing, setProbing] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [probe, setProbe] = useState<ProbeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h2 style={{ margin: 0, fontFamily: "var(--serif)" }}>Add Publication or Website</h2>
          <button className="btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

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

        {error && (
          <div style={{ padding: 12, borderRadius: 10, background: "#fdecee", color: "#991b1b", marginBottom: 12 }}>
            {error}
          </div>
        )}

        {probe && (
          <div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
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
              disabled={subscribing || (probe.status === "error" && !probe.suggested_shim_id)}
            >
              <CheckCircle2 size={15} />
              {subscribing ? "Subscribing…" : "Subscribe"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
