import { startRegistration } from "@simplewebauthn/browser";
import {
  Bell,
  KeyRound,
  Plus,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import React, { useEffect, useState } from "react";
import {
  api,
  formatRelativeTime,
  type AffinityDto,
  type AlertDeliveryDto,
  type NotificationPrefsDto,
  type ProfileMemoryResponse,
} from "../api/client";
import { FeedbackButtons } from "./FeedbackButtons";
import type { ReaderPrefs } from "./ReaderModal";

interface Props {
  readerPrefs: ReaderPrefs;
  onChangeReaderPrefs: (next: ReaderPrefs) => void;
}

const TagEditor: React.FC<{
  label: string;
  hint: string;
  placeholder: string;
  items: string[];
  onChange: (next: string[]) => void;
}> = ({ label, hint, placeholder, items, onChange }) => {
  const [draft, setDraft] = useState("");

  const add = () => {
    const clean = draft.trim();
    if (!clean) return;
    if (!items.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      onChange([...items, clean]);
    }
    setDraft("");
  };

  return (
    <div style={{ marginBottom: 18 }}>
      <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: 2 }}>
        {label}
      </label>
      <p style={{ margin: "0 0 8px", fontSize: "0.8rem", color: "var(--text-muted)" }}>{hint}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {items.length === 0 ? (
          <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", fontStyle: "italic" }}>
            None added yet
          </span>
        ) : (
          items.map((item) => (
            <span key={item} className="dossier-tag">
              {item}
              <button
                type="button"
                className="dossier-tag-remove"
                aria-label={`Remove ${item}`}
                onClick={() => onChange(items.filter((x) => x !== item))}
              >
                <X size={12} />
              </button>
            </span>
          ))
        )}
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          className="input"
          placeholder={placeholder}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="btn" onClick={add}>
          <Plus size={14} /> Add
        </button>
      </div>
    </div>
  );
};

const ENTITY_LABELS: Record<string, string> = {
  topic: "Topics",
  feed: "Publications",
  author: "Authors",
  story_type: "Story Formats",
};

export const InterestProfile: React.FC<Props> = ({ readerPrefs, onChangeReaderPrefs }) => {
  const [memory, setMemory] = useState<ProfileMemoryResponse | null>(null);
  const [coreInterests, setCoreInterests] = useState<string[]>([]);
  const [preferredAngles, setPreferredAngles] = useState<string[]>([]);
  const [turnOffs, setTurnOffs] = useState<string[]>([]);
  const [editorialNote, setEditorialNote] = useState("");
  const [affinityFilter, setAffinityFilter] = useState<string>("all");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefsDto | null>(null);
  const [notifEnabled, setNotifEnabled] = useState(false);
  const [notifLocations, setNotifLocations] = useState<string[]>([]);
  const [notifWatchTopics, setNotifWatchTopics] = useState<string[]>([]);
  const [notifMutedTopics, setNotifMutedTopics] = useState<string[]>([]);
  const [notifIncludeInteresting, setNotifIncludeInteresting] = useState(true);
  const [alertHistory, setAlertHistory] = useState<AlertDeliveryDto[]>([]);
  const [savingNotifs, setSavingNotifs] = useState(false);
  const [testingNotif, setTestingNotif] = useState(false);

  const load = async () => {
    const [data, prefs, history] = await Promise.all([
      api.getMemory(),
      api.getNotificationPrefs().catch(() => null),
      api.getAlertHistory().catch(() => []),
    ]);
    setMemory(data);
    const d = data.dossier || {};
    setCoreInterests(Array.isArray(d.core_interests) ? d.core_interests.map(String) : []);
    setPreferredAngles(Array.isArray(d.preferred_angles) ? d.preferred_angles.map(String) : []);
    setTurnOffs(Array.isArray(d.turn_offs) ? d.turn_offs.map(String) : []);
    setEditorialNote(typeof d.editorial_note === "string" ? d.editorial_note : "");
    if (prefs) {
      setNotifPrefs(prefs);
      setNotifEnabled(prefs.enabled);
      setNotifLocations(prefs.locations || []);
      setNotifWatchTopics(prefs.watch_topics || []);
      setNotifMutedTopics(prefs.muted_topics || []);
      setNotifIncludeInteresting(prefs.include_interesting);
    }
    setAlertHistory(history || []);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const handleSaveNotifs = async () => {
    setSavingNotifs(true);
    try {
      const updated = await api.updateNotificationPrefs({
        enabled: notifEnabled,
        locations: notifLocations,
        watch_topics: notifWatchTopics,
        muted_topics: notifMutedTopics,
        include_interesting: notifIncludeInteresting,
      });
      setNotifPrefs(updated);
      setStatus("Saved breaking & interest alert settings.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to save alert settings");
    } finally {
      setSavingNotifs(false);
    }
  };

  const handleSendTestAlert = async () => {
    setTestingNotif(true);
    try {
      await api.sendTestAlert();
      setStatus("Sent test alert to n8n → Matrix.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to send test alert");
    } finally {
      setTestingNotif(false);
    }
  };

  const handleSaveDossier = async () => {
    setSaving(true);
    try {
      const updated = await api.updateDossier({
        core_interests: coreInterests,
        preferred_angles: preferredAngles,
        turn_offs: turnOffs,
        editorial_note: editorialNote.trim(),
      });
      setMemory(updated);
      setStatus("Saved your editorial taste preferences.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to save preferences");
    } finally {
      setSaving(false);
    }
  };

  const handleResetDossier = async () => {
    const updated = await api.updateDossier({
      core_interests: [],
      preferred_angles: [],
      turn_offs: [],
      editorial_note: "",
    });
    setMemory(updated);
    setCoreInterests([]);
    setPreferredAngles([]);
    setTurnOffs([]);
    setEditorialNote("");
    setStatus("Reset editorial taste dossier to default.");
  };

  const handleAdjustAffinity = async (aff: AffinityDto, delta: number) => {
    const nextScore = aff.score + delta;
    setMemory((prev) =>
      prev
        ? {
            ...prev,
            affinities: prev.affinities.map((a) =>
              a.entity_type === aff.entity_type && a.entity_value === aff.entity_value
                ? { ...a, score: nextScore }
                : a
            ),
          }
        : prev
    );
    try {
      await api.adjustAffinity(
        aff.entity_type as "feed" | "topic" | "author" | "story_type",
        aff.entity_value,
        delta
      );
    } catch {
      load().catch(() => {});
    }
  };

  const handleDeleteAffinity = async (aff: AffinityDto) => {
    setMemory((prev) =>
      prev
        ? {
            ...prev,
            affinities: prev.affinities.filter(
              (a) => !(a.entity_type === aff.entity_type && a.entity_value === aff.entity_value)
            ),
          }
        : prev
    );
    await api.deleteAffinity(aff.entity_type, aff.entity_value).catch(() => {});
  };

  const handleAddPasskey = async () => {
    try {
      const start = await api.registerStart(undefined, "Secondary Device");
      const attResp = await startRegistration({
        optionsJSON: start.public_key.publicKey as Parameters<typeof startRegistration>[0]["optionsJSON"],
      });
      await api.registerFinish(start.challenge_id, attResp, navigator.userAgent.slice(0, 60));
      setStatus("Added new passkey to your account.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Passkey registration cancelled");
    }
  };

  const visibleAffinities = (memory?.affinities || []).filter(
    (a) => affinityFilter === "all" || a.entity_type === affinityFilter
  );

  return (
    <div className="settings-stack">
      <div className="section-header">
        <div>
          <h1 className="section-title">Settings &amp; Preferences</h1>
          <span className="section-subtitle">
            Reading appearance, AI curation preferences, and passkey devices
          </span>
        </div>
        <button className="btn" onClick={handleAddPasskey}>
          <KeyRound size={15} /> Add Passkey Device
        </button>
      </div>

      {status && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: 10,
            background: "var(--positive-soft)",
            color: "var(--positive-text)",
            fontSize: "0.875rem",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{status}</span>
          <button className="btn-ghost" onClick={() => setStatus(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* 1. App & Reading Appearance */}
      <section className="settings-card">
        <h2 className="settings-card-title">Appearance &amp; Reading</h2>
        <p className="settings-card-desc">
          Applies your chosen color scheme across the entire Broadsheet app and sets your preferred article font size.
        </p>

        <div className="appearance-controls">
          <div>
            <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: 8 }}>
              App Theme
            </label>
            <div style={{ display: "flex", gap: 10 }}>
              {(
                [
                  { id: "light", label: "Light", bg: "var(--light-surface)", fg: "var(--light-text)" },
                  { id: "sepia", label: "Sepia", bg: "var(--sepia-bg)", fg: "var(--sepia-text)" },
                  { id: "dark", label: "Dark", bg: "var(--dark-bg)", fg: "var(--dark-text)" },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`theme-swatch ${readerPrefs.theme === t.id ? "active" : ""}`}
                  style={{ background: t.bg, color: t.fg }}
                  onClick={() => onChangeReaderPrefs({ ...readerPrefs, theme: t.id })}
                >
                  Aa · {t.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ minWidth: 240, flex: 1 }}>
            <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: 8 }}>
              Article Font Size: <strong>{readerPrefs.fontSize}px</strong>
            </label>
            <input
              type="range"
              min={15}
              max={26}
              step={1}
              value={readerPrefs.fontSize}
              onChange={(e) =>
                onChangeReaderPrefs({ ...readerPrefs, fontSize: Number(e.target.value) })
              }
              style={{ width: "100%", accentColor: "var(--accent)" }}
            />
          </div>
        </div>

        <div className={`reader-preview theme-${readerPrefs.theme}`}>
          <div className="reader-prose" style={{ fontSize: `${readerPrefs.fontSize}px` }}>
            <p>
              This is how articles will look with <strong>bold emphasis</strong>,{" "}
              <em>italic nuance</em>, and{" "}
              <a href="#preview" onClick={(e) => e.preventDefault()}>
                clickable reference links
              </a>
              .
            </p>
            <blockquote>
              “Well-set typography lets you scan long-form reporting effortlessly without fighting
              the page.”
            </blockquote>
          </div>
        </div>
      </section>

      {/* 1.5 Breaking & Interest Alerts */}
      <section className="settings-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2 className="settings-card-title" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Bell size={18} /> Breaking &amp; Interest Alerts
          </h2>
          <span
            className="badge"
            style={{
              color: notifPrefs?.webhook_configured ? "var(--positive)" : "var(--text-muted)",
            }}
          >
            {notifPrefs?.webhook_configured ? "n8n Webhook Connected" : "Webhook Not Configured"}
          </span>
        </div>
        <p className="settings-card-desc">
          Gemma 4 evaluates newly classified breaking and high-interest stories against your
          location and alert rules, then pushes approved alerts straight to n8n and Matrix.
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 18 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600, fontSize: "0.9rem" }}>
            <input
              type="checkbox"
              checked={notifEnabled}
              onChange={(e) => setNotifEnabled(e.target.checked)}
            />
            Enable breaking &amp; high-interest Matrix alerts
          </label>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: "0.86rem", color: "var(--text-muted)" }}>
            <input
              type="checkbox"
              checked={notifIncludeInteresting}
              onChange={(e) => setNotifIncludeInteresting(e.target.checked)}
            />
            Also alert on standout high-interest picks (not just breaking news)
          </label>
        </div>

        <TagEditor
          label="Home Locations (Local Breaking)"
          hint="Cities, regions, or countries where urgent local news should trigger an alert."
          placeholder="e.g. Brisbane, South East Queensland, Queensland, Australia"
          items={notifLocations}
          onChange={setNotifLocations}
        />

        <TagEditor
          label="Alert Watch Topics"
          hint="Specific beats or phrases you want interrupted for (matched semantically and literally)."
          placeholder="e.g. Brisbane infrastructure, Cybersecurity, Formula 1"
          items={notifWatchTopics}
          onChange={setNotifWatchTopics}
        />

        <TagEditor
          label="Muted Alert Topics"
          hint="Subjects that should never trigger push alerts (even if you sometimes read them)."
          placeholder="e.g. Sports transfer rumours, Celebrity gossip, Opinion"
          items={notifMutedTopics}
          onChange={setNotifMutedTopics}
        />

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: alertHistory.length > 0 ? 18 : 0 }}>
          <button className="btn btn-primary" onClick={handleSaveNotifs} disabled={savingNotifs}>
            <Save size={14} /> {savingNotifs ? "Saving…" : "Save Alert Settings"}
          </button>
          <button
            className="btn"
            onClick={handleSendTestAlert}
            disabled={testingNotif || !notifPrefs?.webhook_configured}
            title={
              notifPrefs?.webhook_configured
                ? "Send a test alert through n8n to Matrix"
                : "Configure BROADSHEET_ALERT_WEBHOOK_URL first"
            }
          >
            <Send size={14} /> {testingNotif ? "Sending…" : "Send Test Alert"}
          </button>
        </div>

        {alertHistory.length > 0 && (
          <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14 }}>
            <div style={{ fontWeight: 600, fontSize: "0.86rem", marginBottom: 8 }}>
              Recent Alert History ({alertHistory.length})
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {alertHistory.slice(0, 10).map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: "8px 10px",
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                    fontSize: "0.84rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <a
                      href={`/news/?article=${encodeURIComponent(item.article_id)}`}
                      style={{ fontWeight: 600, color: "inherit", textDecoration: "none" }}
                    >
                      {item.article_title}
                    </a>
                    <span className="badge">
                      {item.tier} · {item.status} · {formatRelativeTime(item.created_at)}
                    </span>
                  </div>
                  <div style={{ color: "var(--text-muted)", fontSize: "0.8rem", marginTop: 3 }}>
                    {item.feed_title} — {item.reason}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. Editorial Taste Dossier */}
      <section className="settings-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <h2 className="settings-card-title">Editorial Taste Dossier</h2>
          <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
            Auto-refreshes with Gemma 4 every 25 interactions ({memory?.events_since_refresh ?? 0} / 25)
          </span>
        </div>
        <p className="settings-card-desc">
          Guide how Broadsheet and Gemma 4 rank your <strong>Today</strong> edition. Add topics you
          want prioritized, angles you enjoy, or things to filter down.
        </p>

        <TagEditor
          label="Core Interests"
          hint="Topics and domains you want surfaced near the top of Today."
          placeholder="e.g. Cybersecurity, Formula 1, Guitar Gear, Self-hosted Linux"
          items={coreInterests}
          onChange={setCoreInterests}
        />

        <TagEditor
          label="Preferred Angles"
          hint="Styles of journalism you prefer."
          placeholder="e.g. Deep technical dives, Australian local impact, Long-form reviews"
          items={preferredAngles}
          onChange={setPreferredAngles}
        />

        <TagEditor
          label="Turn-offs"
          hint="Patterns or subjects you want pushed down."
          placeholder="e.g. Clickbait listicles, Celebrity gossip, Transfer rumours"
          items={turnOffs}
          onChange={setTurnOffs}
        />

        <div style={{ marginBottom: 16 }}>
          <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: 4 }}>
            Editorial Note
          </label>
          <p style={{ margin: "0 0 8px", fontSize: "0.8rem", color: "var(--text-muted)" }}>
            Plain-English guidance passed directly to Gemma 4 when re-ranking your top stories.
          </p>
          <textarea
            className="input"
            rows={3}
            placeholder="e.g. Prioritize deep engineering, Australian tech/local news, and Formula 1 analysis over short press releases."
            value={editorialNote}
            onChange={(e) => setEditorialNote(e.target.value)}
          />
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-primary" onClick={handleSaveDossier} disabled={saving}>
            <Save size={14} /> {saving ? "Saving…" : "Save Preferences"}
          </button>
          <button className="btn" onClick={handleResetDossier}>
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </section>

      {/* 3. Learned Affinities */}
      <section className="settings-card">
        <h2 className="settings-card-title">Learned Affinities</h2>
        <p className="settings-card-desc">
          Automatically learned from your reads, bookmarks, and thumbs up/down ratings (decays
          gradually over 14 days). Boost, demote, or remove any item directly.
        </p>

        <div className="nav-tabs" style={{ marginBottom: 16, width: "fit-content" }}>
          {(["all", "topic", "feed", "author", "story_type"] as const).map((k) => (
            <button
              key={k}
              className={`nav-tab ${affinityFilter === k ? "active" : ""}`}
              onClick={() => setAffinityFilter(k)}
            >
              {k === "all" ? "All" : ENTITY_LABELS[k]}
            </button>
          ))}
        </div>

        {visibleAffinities.length === 0 ? (
          <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", margin: 0 }}>
            No learned signals in this category yet. Read, bookmark, or rate articles and topics to
            build your profile.
          </p>
        ) : (
          <div className="affinity-list">
            {visibleAffinities.map((aff) => {
              const pct = Math.min(100, Math.round((Math.abs(aff.score) / 6) * 100));
              const positive = aff.score >= 0;
              return (
                <div
                  key={`${aff.entity_type}:${aff.entity_value}`}
                  className="affinity-row"
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className="badge">{ENTITY_LABELS[aff.entity_type] || aff.entity_type}</span>
                      <strong style={{ fontSize: "0.92rem" }}>{aff.display_label}</strong>
                    </div>
                    <div className="affinity-bar-track">
                      <div
                        className="affinity-bar-fill"
                        style={{
                          width: `${Math.max(8, pct)}%`,
                          background: positive ? "var(--positive-strong)" : "var(--negative-strong)",
                        }}
                      />
                    </div>
                  </div>
                  <strong
                    style={{
                      minWidth: 52,
                      textAlign: "right",
                      fontSize: "0.85rem",
                      color: positive ? "var(--positive)" : "var(--negative)",
                    }}
                  >
                    {positive ? `+${aff.score.toFixed(1)}` : aff.score.toFixed(1)}
                  </strong>
                  <div style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
                    <FeedbackButtons
                      variant="surface"
                      size={14}
                      value={aff.score}
                      upTitle="Boost (+1)"
                      downTitle="Demote (-1)"
                      onThumbsUp={() => handleAdjustAffinity(aff, 1)}
                      onThumbsDown={() => handleAdjustAffinity(aff, -1)}
                    />
                    <button
                      type="button"
                      className="action-btn action-btn-surface"
                      title="Remove affinity"
                      onClick={() => handleDeleteAffinity(aff)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
