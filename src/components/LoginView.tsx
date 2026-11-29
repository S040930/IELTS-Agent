import { useState, type FormEvent } from "react";
import { Icon } from "./Icon.js";

type Mode = "login" | "register";
type Credentials =
  | { mode: "login"; identifier: string; password: string }
  | { mode: "register"; username: string; email: string; password: string };

export function LoginView({ initialError, onSubmit }: {
  initialError: string;
  onSubmit: (credentials: Credentials) => Promise<void>;
}) {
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
    catch (reason) { setError(reason instanceof Error ? reason.message : "暂时无法登录，请重试。"); }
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
          <strong>不学雅思</strong>
          <span>English Studio</span>
        </div>
      </div>
      <h1>{registering ? "创建个人学习账号" : "欢迎回到学习空间"}</h1>
      <p className="login-copy">{registering ? "注册后可用用户名或邮箱登录。" : "登录后继续你的听力、阅读机考训练与 AI 口语对话。"}</p>
      <form onSubmit={(event) => void submit(event)}>
        {registering ? <>
          <label className="field"><span>用户名</span>
            <input autoComplete="username" autoCapitalize="none" spellCheck={false} className="input"
              value={username} onChange={(event) => setUsername(event.target.value)}
              required minLength={3} maxLength={32} autoFocus aria-describedby="username-requirements" />
          </label>
          <p className="login-hint" id="username-requirements">3–32 位英文字母、数字、点、下划线或连字符，以字母或数字开头。</p>
          <label className="field"><span>邮箱</span>
            <input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} className="input"
              value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} />
          </label>
        </> : <label className="field"><span>用户名或邮箱</span>
          <input autoComplete="username" autoCapitalize="none" spellCheck={false} className="input"
            value={identifier} onChange={(event) => setIdentifier(event.target.value)} required maxLength={254} autoFocus />
        </label>}
        <label className="field"><span>密码</span>
          <input autoComplete={registering ? "new-password" : "current-password"} className="input" type="password"
            value={password} onChange={(event) => setPassword(event.target.value)}
            minLength={registering ? 12 : undefined} maxLength={256} required
            aria-describedby={registering ? "password-requirements" : undefined} />
        </label>
        {registering && <p className="login-hint" id="password-requirements">至少 12 个字符。</p>}
        {error && <p className="login-error" role="alert">{error}</p>}
        <button className="button button-primary login-submit" disabled={busy}>
          {busy ? "正在处理…" : registering ? "注册并登录" : "登录"}
          {!busy && <Icon name="arrow" size={15} />}
        </button>
      </form>
      <div className="login-footnote">
        <span>{registering ? "已有账号？" : "第一次使用？"}</span>
        <button className="button button-soft button-small" type="button" disabled={busy} onClick={() => {
          setMode(registering ? "login" : "register");
          setError("");
          setPassword("");
        }}>{registering ? "返回登录" : "注册账号"}</button>
      </div>
    </section>
  </main>;
}
