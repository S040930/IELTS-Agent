import { useState, type FormEvent } from "react";
import { t, useI18n } from "../i18n/index.js";
import { Icon } from "./Icon.js";

type Mode = "login" | "register";
type Credentials =
  | { mode: "login"; identifier: string; password: string }
  | { mode: "register"; username: string; email: string; password: string };

export function LoginView({ initialError, onSubmit }: {
  initialError: string;
  onSubmit: (credentials: Credentials) => Promise<void>;
}) {
  useI18n();
  const [mode, setMode] = useState<Mode>("login");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const registering = mode === "register";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit(registering ? { mode, username, email, password } : { mode, identifier, password });
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : t("login.errorFallback")); }
    finally { setBusy(false); }
  }

  return <main className="login-page">
    <section className="login-card">
      <div className="login-brand">
        <span className="brand-emblem" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 6.5C4 5.1 5.1 4 6.5 4H11a2 2 0 0 1 2 2v13.5a1.5 1.5 0 0 0-1.5-1.5H6.5A2.5 2.5 0 0 0 4 20.5z" />
            <path d="M20 6.5C20 5.1 18.9 4 17.5 4H13a2 2 0 0 0-2 2v13.5a1.5 1.5 0 0 1 1.5-1.5h5a2.5 2.5 0 0 1 2.5 2.5z" />
          </svg>
        </span>
        <div className="login-brand-copy">
          <strong>{t("brand.name")}</strong>
          <span>{t("login.brandSubtitle")}</span>
        </div>
      </div>
      <h1>{t(registering ? "login.registerTitle" : "login.loginTitle")}</h1>
      <p className="login-copy">{t(registering ? "login.registerCopy" : "login.loginCopy")}</p>
      <form onSubmit={(event) => void submit(event)}>
        {registering ? <>
          <label className="field"><span>{t("login.username")}</span>
            <input autoComplete="username" autoCapitalize="none" spellCheck={false} className="input"
              value={username} onChange={(event) => setUsername(event.target.value)}
              required minLength={3} maxLength={32} autoFocus aria-describedby="username-requirements" />
          </label>
          <p className="login-hint" id="username-requirements">{t("login.usernameHint")}</p>
          <label className="field"><span>{t("login.email")}</span>
            <input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} className="input"
              value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} />
          </label>
        </> : <label className="field"><span>{t("login.identifier")}</span>
          <input autoComplete="username" autoCapitalize="none" spellCheck={false} className="input"
            value={identifier} onChange={(event) => setIdentifier(event.target.value)} required maxLength={254} autoFocus />
        </label>}
        <label className="field"><span>{t("login.password")}</span>
          <input autoComplete={registering ? "new-password" : "current-password"} className="input" type="password"
            value={password} onChange={(event) => setPassword(event.target.value)}
            minLength={registering ? 12 : undefined} maxLength={256} required
            aria-describedby={registering ? "password-requirements" : undefined} />
        </label>
        {registering && <p className="login-hint" id="password-requirements">{t("login.passwordHint")}</p>}
        {error && <p className="login-error" role="alert">{error}</p>}
        <button className="button button-primary login-submit" disabled={busy}>
          {busy ? t("login.busy") : t(registering ? "login.submitRegister" : "login.submitLogin")}
          {!busy && <Icon name="arrow" size={15} />}
        </button>
      </form>
      <div className="login-footnote">
        <span>{t(registering ? "login.haveAccount" : "login.firstTime")}</span>
        <button className="button button-soft button-small" type="button" disabled={busy} onClick={() => {
          setMode(registering ? "login" : "register");
          setError("");
          setPassword("");
        }}>{t(registering ? "login.back" : "login.register")}</button>
      </div>
    </section>
  </main>;
}
