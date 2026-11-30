import { useEffect, useState, type FormEvent } from "react";
import { api } from "../services/api.js";
import type { LearningMemory, MemoryScope } from "../shared/memory.js";

const scopes: Record<MemoryScope, string> = { all: "所有科目", listening: "听力", reading: "阅读", speaking: "口语" };

export function MemoryPanel() {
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
    catch (reason) { setError(reason instanceof Error ? reason.message : "读取失败。"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  async function changeAutoSave(enabled: boolean) {
    setBusy(true); setError("");
    try { await api.setMemoryAutoSave(enabled); setAutoSave(enabled); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "设置失败。"); }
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
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败。"); }
    finally { setBusy(false); }
  }

  async function remove(item: LearningMemory) {
    if (!window.confirm("删除这条学习记忆？")) return;
    setBusy(true); setError("");
    try {
      await api.deleteMemory(item.id);
      setItems(previous => previous.filter(value => value.id !== item.id));
      if (editing === item.id) reset();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "删除失败。"); }
    finally { setBusy(false); }
  }

  return <section className="profile-form profile-edit memory-panel" aria-labelledby="memory-title">
    <div><h2 id="memory-title">学习记忆</h2><p className="profile-note">记录当前账号的学习偏好和练习策略。导师、口语反馈与每日规划会参考相关记忆。可自动保存口语改进建议，并随时修正、停用或删除。每个账号最多 100 条，达到上限后暂停新增建议。</p></div>
    {error && <p role="alert">{error} <button className="text-action" disabled={busy || loading} onClick={() => void load()}>重新加载</button></p>}
    {loading && <p role="status">正在读取学习记忆…</p>}
    {loaded && <>
      <label><input type="checkbox" checked={autoSave} disabled={busy || loading} onChange={event => void changeAutoSave(event.target.checked)} /> 自动保存口语建议</label>
      <form onSubmit={event => void save(event)} className="profile-form-inner">
        <label className="field"><span>{editing ? "修改记忆" : "添加学习偏好或策略"}</span>
          <textarea className="input" rows={3} maxLength={800} required value={content} disabled={busy || loading}
            placeholder="例如：先给我一个具体例子，再解释语法规则。" onChange={event => setContent(event.target.value)} /></label>
        <label className="field"><span>适用科目</span><select className="input" value={scope} disabled={busy || loading} onChange={event => setScope(event.target.value as MemoryScope)}>
          {Object.entries(scopes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label><input type="checkbox" checked={active} disabled={busy || loading} onChange={event => setActive(event.target.checked)} /> 用于之后的个性化学习</label>
        <div className="inline-actions"><button className="button button-primary" disabled={busy || loading || !content.trim()}>{busy ? "处理中…" : editing ? "保存修改" : "记住"}</button>
          {editing && <button type="button" className="button button-outline" disabled={busy || loading} onClick={reset}>取消编辑</button>}</div>
      </form>
      {items.length === 0 && <p>还没有记忆，可以从一条学习偏好开始。</p>}
      <div className="memory-list">{[...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)).map(item => <article key={item.id}>
        <p>{item.content}</p><small>{[scopes[item.scope], item.source === "user" ? "你记录或确认" : "口语复盘建议 · 待验证", item.topic, new Date(item.updatedAt).toLocaleDateString(), item.active ? "使用中" : "已停用"].filter(Boolean).join(" · ")}</small>
        <div className="inline-actions"><button className="text-action" disabled={busy || loading} onClick={() => { setEditing(item.id); setContent(item.content); setScope(item.scope); setActive(item.active); }}>编辑</button>
          <button className="text-action" disabled={busy || loading} onClick={() => void remove(item)}>删除</button></div>
      </article>)}</div>
    </>}
  </section>;
}
