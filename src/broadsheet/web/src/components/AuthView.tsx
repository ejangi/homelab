import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { KeyRound, ShieldCheck } from "lucide-react";
import React, { useState } from "react";
import { api, type UserInfo } from "../api/client";
import { BroadsheetLogo } from "./BroadsheetLogo";

interface Props {
  inviteToken: string | null;
  onAuthenticated: (user: UserInfo) => void;
}

export const AuthView: React.FC<Props> = ({ inviteToken, onAuthenticated }) => {
  const [tokenInput, setTokenInput] = useState(inviteToken || "");
  const [mode, setMode] = useState<"login" | "register">(inviteToken ? "register" : "login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      const start = await api.loginStart();
      const assertion = await startAuthentication({
        optionsJSON: start.public_key.publicKey as Parameters<typeof startAuthentication>[0]["optionsJSON"],
      });
      const done = await api.loginFinish(
        start.challenge_id,
        assertion,
        navigator.userAgent.slice(0, 60)
      );
      onAuthenticated(done.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const start = await api.registerStart(tokenInput.trim(), "Primary Passkey");
      const att = await startRegistration({
        optionsJSON: start.public_key.publicKey as Parameters<typeof startRegistration>[0]["optionsJSON"],
      });
      const done = await api.registerFinish(
        start.challenge_id,
        att,
        navigator.userAgent.slice(0, 60)
      );
      window.history.replaceState({}, "", "/news/");
      onAuthenticated(done.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey registration failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-card">
      <div className="brand" style={{ justifyContent: "center", marginBottom: 10 }}>
        <BroadsheetLogo markSize={34} />
      </div>
      <p style={{ color: "var(--text-muted)", fontSize: "0.9rem", marginBottom: 24 }}>
        Self-hosted editorial news &amp; custom feed reader
      </p>

      {error && (
        <div style={{ padding: 10, borderRadius: 10, background: "var(--negative-soft)", color: "var(--negative-text)", marginBottom: 16, fontSize: "0.85rem" }}>
          {error}
        </div>
      )}

      {mode === "login" ? (
        <div>
          <button
            className="btn btn-primary"
            style={{ width: "100%", justifyContent: "center", padding: "12px 16px" }}
            onClick={handleLogin}
            disabled={busy}
          >
            <KeyRound size={16} />
            {busy ? "Waiting for Passkey…" : "Sign in with Passkey"}
          </button>
          <button
            className="btn-ghost"
            style={{ marginTop: 14, fontSize: "0.82rem", color: "var(--text-muted)" }}
            onClick={() => setMode("register")}
          >
            Have an invite token? Register a passkey
          </button>
        </div>
      ) : (
        <form onSubmit={handleRegister}>
          <input
            className="input"
            placeholder="Paste invite token"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            required
            style={{ marginBottom: 12 }}
          />
          <button
            className="btn btn-accent"
            type="submit"
            style={{ width: "100%", justifyContent: "center", padding: "12px 16px" }}
            disabled={busy}
          >
            <ShieldCheck size={16} />
            {busy ? "Creating Passkey…" : "Register Passkey"}
          </button>
          <button
            type="button"
            className="btn-ghost"
            style={{ marginTop: 14, fontSize: "0.82rem", color: "var(--text-muted)" }}
            onClick={() => setMode("login")}
          >
            Already registered? Sign in
          </button>
        </form>
      )}
    </div>
  );
};
