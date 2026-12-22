import {
  Activity,
  CheckCircle2,
  Copy,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  UserPlus,
  XCircle,
} from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { api, type AdminOverviewResponse } from "../api/client";

function formatBrisbane(iso: string | null): string {
  if (!iso) return "Idle";
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return "—";
  const diffSec = Math.round((d.getTime() - Date.now()) / 1000);
  const formatted = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Brisbane",
    day: "2-digit",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(d);
  if (diffSec <= 0) return `Due now (${formatted})`;
  if (diffSec < 60) return `In ${diffSec}s (${formatted})`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `In ${mins}m (${formatted})`;
  return formatted;
}

export const AdminDashboard: React.FC = () => {
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Invite creator
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.adminOverview();
      setData(res);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Failed to load admin overview");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const runAction = async (label: string, fn: () => Promise<string>) => {
    setBusyAction(label);
    try {
      const msg = await fn();
      setNotice(msg);
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : `${label} failed`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !displayName.trim()) return;
    setBusyAction("invite");
    try {
      const res = await api.adminCreateInvite({
        username: username.trim(),
        display_name: displayName.trim(),
        is_admin: isAdmin,
      });
      setInviteUrl(res.invite_url);
      setUsername("");
      setDisplayName("");
      setIsAdmin(false);
      setNotice("Created 24-hour single-use passkey registration invite.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Invite creation failed");
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="magazine-stack">
        <div className="skeleton skeleton-row" />
        <div className="grid-pair">
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
        </div>
      </div>
    );
  }

  return (
    <div className="settings-stack">
      <div className="section-header">
        <div>
          <h1 className="section-title" style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Shield size={24} /> Admin Dashboard
          </h1>
          <span className="section-subtitle">
            Live queues, schedules (Australia/Brisbane), service health, and user invites
          </span>
        </div>
        <button className="btn" onClick={() => load()}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {notice && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: 10,
            background: "var(--surface)",
            border: "1px solid var(--border)",
            fontSize: "0.875rem",
          }}
        >
          {notice}
        </div>
      )}

      {data && (
        <>
          {/* Service Health & Top Counters */}
          <div className="admin-stat-grid">
            <div className="admin-stat-card">
              <div className="admin-stat-label">LM Studio ({data.lm_studio_model})</div>
              <div className="admin-stat-value" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {data.lm_studio_reachable ? (
                  <>
                    <CheckCircle2 size={18} color="var(--positive)" /> Online
                  </>
                ) : (
                  <>
                    <XCircle size={18} color="var(--negative)" /> Offline
                  </>
                )}
              </div>
            </div>
            <div className="admin-stat-card">
              <div className="admin-stat-label">Extractor Sidecar</div>
              <div className="admin-stat-value" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {data.extractor_reachable ? (
                  <>
                    <CheckCircle2 size={18} color="var(--positive)" /> Healthy
                  </>
                ) : (
                  <>
                    <XCircle size={18} color="var(--negative)" /> Unreachable
                  </>
                )}
              </div>
            </div>
            <div className="admin-stat-card">
              <div className="admin-stat-label">Articles / Clusters</div>
              <div className="admin-stat-value">
                {data.articles_count} <span className="admin-stat-sub">/ {data.clusters_count}</span>
              </div>
            </div>
            <div className="admin-stat-card">
              <div className="admin-stat-label">Users / Active Sessions</div>
              <div className="admin-stat-value">
                {data.users_count}{" "}
                <span className="admin-stat-sub">/ {data.active_sessions_count}</span>
              </div>
            </div>
          </div>

          {/* Queue Cards with Next Run Due At */}
          <section className="settings-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
              <div>
                <h2 className="settings-card-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Activity size={18} /> Background Queues &amp; Schedules
                </h2>
                <p className="settings-card-desc" style={{ marginBottom: 0 }}>
                  All queues persist in Postgres and resume automatically after restarts.
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  className="btn"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runAction("poll", async () => {
                      const r = await api.adminPollDue();
                      return r.message;
                    })
                  }
                >
                  <RefreshCw size={14} /> Poll Due Feeds
                </button>
                <button
                  className="btn"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runAction("backoffs", async () => {
                      const r = await api.adminResetBackoffs();
                      return r.message;
                    })
                  }
                >
                  <RotateCcw size={14} /> Clear Backoffs
                </button>
                <button
                  className="btn"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runAction("gc", async () => {
                      const r = await api.adminRunGc();
                      return `Image GC complete: purged ${r.deleted} expired thumbnail(s).`;
                    })
                  }
                >
                  <Trash2 size={14} /> Run Image GC
                </button>
              </div>
            </div>

            <div className="grid-pair">
              <div className="queue-card">
                <div className="queue-title">1. Feed Poller (checks every 60s)</div>
                <div className="queue-metrics">
                  <span><strong>{data.queues.feed_total}</strong> feeds</span>
                  <span><strong>{data.queues.feed_due_now}</strong> due now</span>
                  <span><strong>{data.queues.feed_failing}</strong> failing</span>
                </div>
                <div className="queue-next">
                  Next poll due: <strong>{formatBrisbane(data.queues.next_feed_poll_due_at)}</strong>
                </div>
              </div>

              <div className="queue-card">
                <div className="queue-title">2. Horizontal Extractor (every 2s, 1/domain)</div>
                <div className="queue-metrics">
                  <span><strong>{data.queues.extract_pending}</strong> pending</span>
                  <span><strong>{data.queues.extract_completed}</strong> extracted</span>
                  <span><strong>{data.queues.extract_paywalled}</strong> paywalled</span>
                  <span><strong>{data.queues.extract_failed}</strong> failed</span>
                </div>
                <div className="queue-next">
                  Next extraction due: <strong>{formatBrisbane(data.queues.next_extract_due_at)}</strong>
                </div>
              </div>

              <div className="queue-card">
                <div className="queue-title">3. Stage 1 CPU Embeddings (every 5s)</div>
                <div className="queue-metrics">
                  <span><strong>{data.queues.stage1_pending}</strong> awaiting embed</span>
                  <span>
                    <strong>{data.queues.stage2_pending + data.queues.stage2_completed}</strong> embedded
                  </span>
                </div>
                <div className="queue-next">
                  Runs automatically every 5 seconds on local CPU (`fastembed`).
                </div>
              </div>

              <div className="queue-card">
                <div className="queue-title">4. Stage 2 Gemma 4 + Brass Tacks (every 15s)</div>
                <div className="queue-metrics">
                  <span><strong>{data.queues.stage2_pending}</strong> queued</span>
                  <span><strong>{data.queues.stage2_completed}</strong> completed</span>
                  <span><strong>{data.queues.brass_tacks_count}</strong> with Brass Tacks</span>
                </div>
                <div className="queue-next">
                  Next AI batch due: <strong>{formatBrisbane(data.queues.next_stage2_due_at)}</strong>
                </div>
              </div>
            </div>
          </section>

          {/* Create Passkey Invite */}
          <section className="settings-card">
            <h2 className="settings-card-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <UserPlus size={18} /> Create Passkey Registration Invite
            </h2>
            <p className="settings-card-desc">
              Generate a 24-hour single-use passkey onboarding link for a new user.
            </p>
            <form
              onSubmit={handleCreateInvite}
              style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}
            >
              <input
                className="input"
                style={{ maxWidth: 200 }}
                placeholder="username (e.g. jane)"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
              <input
                className="input"
                style={{ maxWidth: 220 }}
                placeholder="Display Name (e.g. Jane)"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.85rem" }}>
                <input
                  type="checkbox"
                  checked={isAdmin}
                  onChange={(e) => setIsAdmin(e.target.checked)}
                />
                Admin
              </label>
              <button className="btn btn-primary" type="submit" disabled={busyAction !== null}>
                Generate Invite Link
              </button>
            </form>
            {inviteUrl && (
              <div
                style={{
                  marginTop: 12,
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "var(--surface-subtle)",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  wordBreak: "break-all",
                  fontSize: "0.82rem",
                }}
              >
                <code style={{ flex: 1 }}>{inviteUrl}</code>
                <button
                  className="btn"
                  onClick={async () => {
                    await navigator.clipboard.writeText(inviteUrl).catch(() => {});
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                >
                  <Copy size={14} /> {copied ? "Copied" : "Copy"}
                </button>
              </div>
            )}
          </section>

          {/* Active Domain Cooldowns / Rate Limits */}
          {data.rate_limits.length > 0 && (
            <section className="settings-card">
              <h2 className="settings-card-title">Domain Cooldowns &amp; Rate Limits</h2>
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Next Allowed</th>
                      <th>Backoff Streak</th>
                      <th>Last Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rate_limits.map((rl) => (
                      <tr key={rl.domain}>
                        <td><code>{rl.domain}</code></td>
                        <td>{formatBrisbane(rl.next_allowed_at)}</td>
                        <td>{rl.consecutive_rate_limits}</td>
                        <td>{rl.last_status ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Feed Schedule & Health Table */}
          <section className="settings-card">
            <h2 className="settings-card-title">Feed Poll Schedule &amp; Health ({data.feeds.length})</h2>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Feed</th>
                    <th>Source</th>
                    <th>Articles</th>
                    <th>Next Poll Due</th>
                    <th>Status / Error</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.feeds.map((f) => (
                    <tr key={f.id}>
                      <td><strong>{f.title}</strong></td>
                      <td>
                        <span className="badge">{f.shim_id ? `shim:${f.shim_id}` : f.status}</span>
                      </td>
                      <td>{f.article_count}</td>
                      <td style={{ fontSize: "0.8rem" }}>{formatBrisbane(f.next_poll_due_at)}</td>
                      <td style={{ fontSize: "0.8rem", color: f.last_error ? "var(--negative)" : "var(--text-muted)" }}>
                        {f.last_error ? f.last_error.slice(0, 70) : "OK"}
                      </td>
                      <td>
                        <button
                          className="btn"
                          style={{ padding: "4px 10px", fontSize: "0.78rem" }}
                          onClick={() =>
                            runAction(`poll-${f.id}`, async () => {
                              const r = await api.pollFeed(f.id);
                              return `Polled ${f.title}: ${r.ingested} new article(s) queued.`;
                            })
                          }
                        >
                          Poll
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
