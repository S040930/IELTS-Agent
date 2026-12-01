import { useEffect, useState, type FormEvent } from "react";
import { localeTag, useI18n, type MessageKey } from "../i18n/index.js";
import { api } from "../services/api.js";
import type { LearningMemory, MemoryScope } from "../shared/memory.js";

const scopeKeys: Record<MemoryScope, MessageKey> = {
  all: "memory.scope.all",
  listening: "memory.scope.listening",
  reading: "memory.scope.reading",
  speaking: "memory.scope.speaking",
};

export function MemoryPanel() {
  const { locale, t } = useI18n();
  const [items, setItems] = useState<LearningMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [autoSave, setAutoSave] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [content, setContent] = useState("");
  const [scope, setScope] = useState<MemoryScope>("all");
  const [active, setActive] = useState(true);

  async function load() {
    setLoading(true); setError("");
    try { const data = await api.memories(); setItems(data.memories); setAutoSave(data.autoSave); setLoaded(true); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t("memory.loadFailed")); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  async function changeAutoSave(enabled: boolean) {
    setBusy(true); setError("");
    try { await api.setMemoryAutoSave(enabled); setAutoSave(enabled); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t("memory.settingFailed")); }
    finally { setBusy(false); }
  }

  function reset() { setEditing(undefined); setContent(""); setScope("all"); setActive(true); }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const memory = await api.saveMemory({ content, scope, active }, editing);
      setItems(previous => [memory, ...previous.filter(item => item.id !== memory.id)]);
      reset();
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("memory.saveFailed")); }
    finally { setBusy(false); }
  }

  async function remove(item: LearningMemory) {
    if (!window.confirm(t("memory.deleteConfirm"))) return;
    setBusy(true); setError("");
    try {
      await api.deleteMemory(item.id);
      setItems(previous => previous.filter(value => value.id !== item.id));
      if (editing === item.id) reset();
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("memory.deleteFailed")); }
    finally { setBusy(false); }
  }

  return <section className="profile-form profile-edit memory-panel" aria-labelledby="memory-title">
    <div><h2 id="memory-title">{t("memory.title")}</h2><p className="profile-note">{t("memory.note")}</p></div>
    {error && <p role="alert">{error} <button className="text-action" disabled={busy || loading} onClick={() => void load()}>{t("memory.retry")}</button></p>}
    {loading && <p role="status">{t("memory.loading")}</p>}
    {loaded && <>
      <label><input type="checkbox" checked={autoSave} disabled={busy || loading} onChange={event => void changeAutoSave(event.target.checked)} /> {t("memory.autoSave")}</label>
      <form onSubmit={event => void save(event)} className="profile-form-inner">
        <label className="field"><span>{editing ? t("memory.editTitle") : t("memory.addTitle")}</span>
          <textarea className="input" rows={3} maxLength={800} required value={content} disabled={busy || loading}
            placeholder={t("memory.placeholder")} onChange={event => setContent(event.target.value)} /></label>
        <label className="field"><span>{t("memory.scope")}</span><select className="input" value={scope} disabled={busy || loading} onChange={event => setScope(event.target.value as MemoryScope)}>
          {(Object.keys(scopeKeys) as MemoryScope[]).map(value => <option key={value} value={value}>{t(scopeKeys[value])}</option>)}</select></label>
        <label><input type="checkbox" checked={active} disabled={busy || loading} onChange={event => setActive(event.target.checked)} /> {t("memory.activeLabel")}</label>
        <div className="inline-actions"><button className="button button-primary" disabled={busy || loading || !content.trim()}>{busy ? t("memory.processing") : editing ? t("memory.save") : t("memory.remember")}</button>
          {editing && <button type="button" className="button button-outline" disabled={busy || loading} onClick={reset}>{t("memory.cancel")}</button>}</div>
      </form>
      {items.length === 0 && <p>{t("memory.empty")}</p>}
      <div className="memory-list">{[...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)).map(item => <article key={item.id}>
        <p>{item.content}</p><small>{[t(scopeKeys[item.scope]), item.source === "user" ? t("memory.sourceUser") : t("memory.sourceSpeaking"), item.topic, new Date(item.updatedAt).toLocaleDateString(localeTag(locale)), item.active ? t("memory.active") : t("memory.inactive")].filter(Boolean).join(" · ")}</small>
        <div className="inline-actions"><button className="text-action" disabled={busy || loading} onClick={() => { setEditing(item.id); setContent(item.content); setScope(item.scope); setActive(item.active); }}>{t("memory.edit")}</button>
          <button className="text-action" disabled={busy || loading} onClick={() => void remove(item)}>{t("memory.delete")}</button></div>
      </article>)}</div>
    </>}
  </section>;
}
