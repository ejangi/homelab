import { startRegistration } from "@simplewebauthn/browser";
import { KeyRound, RotateCcw, Save } from "lucide-react";
import React, { useEffect, useState } from "react";
import { api, type ProfileMemoryResponse } from "../api/client";

export const InterestProfile: React.FC = () => {
  const [memory, setMemory] = useState<ProfileMemoryResponse | null>(null);
  const [dossierText, setDossierText] = useState("{}");
  const [status, setStatus] = useState<string | null>(null);

  const load = async () => {
    const data = await api.getMemory();
    setMemory(data);
    setDossierText(JSON.stringify(data.dossier, null, 2));
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const handleSaveDossier = async () => {
    try {
      const parsed = JSON.parse(dossierText);
      const updated = await api.updateDossier(parsed);
      setMemory(updated);
      setStatus("Saved editorial dossier.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Invalid JSON");
    }
  };

  const handleResetDossier = async () => {
    const updated = await api.updateDossier({});
    setMemory(updated);
    setDossierText("{}");
    setStatus("Reset editorial dossier.");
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

  return (
    <div>
      <div className="section-header">
        <h1 className="section-title">Interest Profile</h1>
        <button className="btn" onClick={handleAddPasskey}>
          <KeyRound size={15} /> Add Passkey Device
        </button>
      </div>

      {status && (
        <div style={{ padding: 12, borderRadius: 10, background: "var(--surface)", border: "1px solid var(--border)", marginBottom: 16 }}>
          {status}
        </div>
      )}

      <div className="grid-pair">
        <section style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20 }}>
          <h3 style={{ marginTop: 0, fontFamily: "var(--serif)" }}>Layer 2 — Entity Affinities</h3>
          {!memory || memory.affinities.length === 0 ? (
            <p style={{ color: "var(--text-muted)", fontSize: "0.9rem" }}>
              Read, bookmark, or rate articles to build your personalized affinity profile.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {memory.affinities.map((aff) => (
                <div
                  key={`${aff.entity_type}:${aff.entity_value}`}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.875rem" }}
                >
                  <span>
                    <span className="badge" style={{ marginRight: 8 }}>{aff.entity_type}</span>
                    {aff.entity_value}
                  </span>
                  <strong style={{ color: aff.score >= 0 ? "#15803d" : "#b91c1c" }}>
                    {aff.score >= 0 ? `+${aff.score.toFixed(2)}` : aff.score.toFixed(2)}
                  </strong>
                </div>
              ))}
            </div>
          )}
        </section>

        <section style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20 }}>
          <h3 style={{ marginTop: 0, fontFamily: "var(--serif)" }}>Layer 3 — Editorial Taste Dossier</h3>
          <p style={{ fontSize: "0.82rem", color: "var(--text-muted)" }}>
            Events since last Gemma 4 refresh: <strong>{memory?.events_since_refresh ?? 0}</strong> / 25
          </p>
          <textarea
            className="input"
            rows={12}
            style={{ fontFamily: "monospace", fontSize: "0.82rem" }}
            value={dossierText}
            onChange={(e) => setDossierText(e.target.value)}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button className="btn btn-primary" onClick={handleSaveDossier}>
              <Save size={14} /> Save Dossier
            </button>
            <button className="btn" onClick={handleResetDossier}>
              <RotateCcw size={14} /> Reset
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
