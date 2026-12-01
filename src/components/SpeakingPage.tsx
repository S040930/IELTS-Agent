import "./speaking.css";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { t, useI18n } from "../i18n/index.js";
import { partTitle, topicLabel } from "../i18n/labels.js";
import type { MessageKey } from "../i18n/types.js";
import { api } from "../services/api.js";
import { SpeakingCall, type CallPhase } from "../services/speaking-call.js";
import { parts } from "../services/speaking-topics.js";
import type { SpeakingLine, SpeakingPart, SpeakingRecord, SpeakingSummary } from "../shared/speaking.js";
import { SpeakingDemo } from "./SpeakingDemo.js";
import { SpeakingReview, Transcript, dateLabel } from "./SpeakingReview.js";
import { Icon } from "./Icon.js";

const message = (error: unknown) => error instanceof Error ? error.message : t("speaking.error.generic");
const phaseKeys: Record<CallPhase, MessageKey> = {
  connecting: "speaking.phase.connecting",
  preparing: "speaking.phase.preparing",
  speaking: "speaking.phase.speaking",
  reviewing: "speaking.phase.reviewing",
};
export function SpeakingPage() {
  useI18n();
  const [demo, setDemo] = useState(false);
  const [part, setPart] = useState<SpeakingPart>(1);
  const [topicIndex, setTopicIndex] = useState(0);
  const topic = parts[part].topics[topicIndex];
  const [sessions, setSessions] = useState<SpeakingSummary[]>([]);
  const [configuration, setConfiguration] = useState<string | null | undefined>(undefined);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [record, setRecord] = useState<SpeakingRecord>();
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<CallPhase>();
  const [status, setStatus] = useState("");
  const [lines, setLines] = useState<SpeakingLine[]>([]);
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [needsPlay, setNeedsPlay] = useState(false);
  const call = useRef<SpeakingCall | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const mounted = useRef(false);
  const selection = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selection.current++;
      call.current?.interrupt();
      call.current = null;
    };
  }, []);
  useEffect(() => {
    let active = true;
    api.speakingHistory().then(value => {
      if (active) { setSessions(value.sessions); setConfiguration(value.configurationError); }
    }).catch(reason => { if (active) setConfiguration(message(reason)); });
    return () => { active = false; };
  }, [loadAttempt]);
  useEffect(() => {
    if (!phase) return;
    let active = true;
    const tick = () => {
      const current = call.current;
      if (!current) return;
      setSeconds(current.remaining());
      void current.level().then(value => { if (active) setLevel(value); }).catch(() => {});
    };
    tick();
    const timer = window.setInterval(tick, 160);
    return () => { active = false; window.clearInterval(timer); };
  }, [phase]);

  async function save(value: SpeakingRecord) {
    if (mounted.current) { setSaving(true); setUnsaved(false); }
    try {
      await api.saveSpeaking(value);
      if (mounted.current) setSessions(previous => [value, ...previous.filter(item => item.id !== value.id)]);
    } catch (reason) {
      if (mounted.current) { setError(message(reason)); setUnsaved(true); }
    } finally { if (mounted.current) setSaving(false); }
  }

  async function playAudio() {
    const player = audio.current;
    if (!player?.srcObject) return;
    try { await player.play(); if (mounted.current) setNeedsPlay(false); }
    catch { if (mounted.current) setNeedsPlay(true); }
  }

  function start() {
    if (call.current || configuration !== null) return;
    const id = crypto.randomUUID();
    selection.current++;
    setError(""); setLines([]); setStatus(""); setMuted(false); setNeedsPlay(false);
    setRecord(undefined); setPhase("connecting");
    const topicTitle = t(topic.titleKey);
    const session = new SpeakingCall(part, topic, {
      phase: setPhase, status: setStatus, lines: setLines,
      audio(stream) {
        if (audio.current) { audio.current.srcObject = stream; void playAudio(); }
      },
      finished(transcript, feedback, reason) {
        call.current = null;
        if (mounted.current) {
          setPhase(undefined); setError(reason); setLevel(0);
          if (audio.current) { audio.current.pause(); audio.current.srcObject = null; }
        }
        if (!transcript.length && !feedback) return;
        const result: SpeakingRecord = { id, part, topic: topicTitle, endedAt: new Date().toISOString(), lines: transcript, feedback };
        if (mounted.current) setRecord(result);
        void save(result);
      },
    });
    call.current = session;
    void session.start();
  }

  async function openRecord(id: string) {
    const version = ++selection.current;
    try {
      const result = await api.speakingRecord(id);
      if (version === selection.current) { setRecord(result); setError(""); }
    } catch (reason) { if (version === selection.current) setError(message(reason)); }
  }

  const question = [...lines].reverse().find(line => line.role === "examiner")?.text || topic.prompt;
  const timed = phase === "preparing" || (part === 2 && phase === "speaking");
  const checking = configuration === undefined;
  const blocked = configuration !== null;
  if (demo) return <SpeakingDemo part={part} topic={topic} onExit={() => setDemo(false)} />;
  return <section className="page-content speech-page">
    <header className="page-title-row"><div><p className="page-eyebrow" lang="en" translate="no">Speaking</p><h1>{record ? t("speaking.reviewTitle") : t("speaking.title")}</h1>
      <p className="page-subtitle">{record ? t("speaking.reviewSubtitle") : t("speaking.subtitle")}</p></div></header>
    <audio ref={audio} autoPlay />
    {error && <p className="speech-notice" role="alert">{error}</p>}
    {record ? <>
      <SpeakingReview record={record} />
      <div className="speech-actions">
        {unsaved && <button className="button button-primary" onClick={() => void save(record)}>{t("speaking.retrySave")}</button>}
        <button className="button button-outline" disabled={saving || unsaved} onClick={() => { setRecord(undefined); setError(""); }}>{t("speaking.back")}</button>
        {saving && <span role="status">{t("speaking.saving")}</span>}
      </div>
    </> : <>
      {!phase && <div className="speech-segments" style={{ "--seg-index": part - 1 } as CSSProperties} aria-label={t("speaking.segmentsAria")}>{([1, 2, 3] as const).map(value =>
        <button key={value} aria-pressed={part === value} onClick={() => { setPart(value); setTopicIndex(0); }}>Part {value}<span>{partTitle(value)}</span></button>)}</div>}
      <article className="speech-panel speech-studio">
        <div className="speech-heading"><div><p className="speech-meta">Part {part} · {partTitle(part)}</p><h2>{t(topic.titleKey)}</h2></div>
          {timed && <span className="speech-clock">{phase === "preparing" ? t("speaking.preparing") : t("speaking.speaking")} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>}</div>
        <p className="speech-question" lang="en">{!phase || part === 2 ? topic.prompt : question}</p>
        {topic.cues && <ul lang="en" className="speech-cues">{topic.cues.map(cue => <li key={cue}>{cue}</li>)}</ul>}
        {!phase ? <>
          <label className="speech-topic">{t("speaking.topic")}<select value={topicIndex} onChange={event => setTopicIndex(Number(event.target.value))}>
            {parts[part].topics.map((entry, index) => <option key={entry.titleKey} value={index}>{t(entry.titleKey)}</option>)}</select></label>
          <p className="speech-meta">{part === 2 && t("speaking.part2Note")}{t("speaking.setupNote")}</p>
          <div className="speech-actions"><button className={"button " + (blocked ? "button-outline" : "button-primary")} disabled={blocked} onClick={start}><Icon name="mic" size={18} />{t("speaking.start")}</button>
          <button className={"button " + (blocked ? "button-primary" : "button-outline")} onClick={() => { selection.current++; setError(""); setDemo(true); }}><Icon name="play" size={16} />{t("speaking.playDemo")}</button>
          {(checking || blocked) && <span className="speech-config" role="status">{checking ? t("speaking.checking") : configuration} <button className="speech-link" onClick={() => setLoadAttempt(n => n + 1)}>{t("speaking.recheck")}</button></span>}</div>
        </> : <>
          <div className="speech-signal" data-active={phase === "speaking" || phase === "preparing" ? "true" : undefined}><div className="speech-wave" aria-hidden="true">
            {[0.28, 0.5, 0.78, 0.96, 1, 0.92, 0.72, 0.46, 0.25].map((n, index) => <i key={index} style={{ transform: "scaleY(" + (0.14 + level * n) + ")" }} />)}</div>
            <span role="status">{phase === "speaking" ? (muted ? t("speaking.muted") : status || t(phaseKeys[phase])) : t(phaseKeys[phase])}</span></div>
          <div className="speech-actions">
            {phase === "preparing" && <button className="button button-primary" onClick={() => void call.current?.beginSpeaking()}>{t("speaking.beginEarly")}</button>}
            {phase === "speaking" && <button className="button button-outline" aria-pressed={muted} onClick={() => { call.current?.mute(!muted); setMuted(!muted); }}>{muted ? t("speaking.unmute") : t("speaking.mute")}</button>}
            {needsPlay && <button className="button button-outline" onClick={() => void playAudio()}>{t("speaking.playExaminer")}</button>}
            <button className="button button-outline" disabled={phase === "reviewing"} onClick={() => call.current?.finish()}>{phase === "connecting" || phase === "preparing" ? t("speaking.cancel") : t("speaking.finish")}</button>
          </div>
          <Transcript lines={lines} />
        </>}
      </article>
      {!phase && <section className="speech-history"><h2>{t("speaking.history")}</h2>{sessions.length ? <ul>{sessions.map(item =>
        <li key={item.id}><button onClick={() => void openRecord(item.id)}><span>Part {item.part} · {topicLabel(item.topic)}</span><small>{dateLabel(item.endedAt)}</small><Icon name="arrow" size={16} /></button></li>
      )}</ul> : <p className="speech-meta">{t("speaking.historyEmpty")}</p>}</section>}
    </>}
  </section>;
}
