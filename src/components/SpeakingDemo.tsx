import { useEffect, useRef, useState } from "react";
import { t, useI18n } from "../i18n/index.js";
import { demos } from "../services/speaking-demo.js";
import type { SpeakingDemoTopic } from "../services/speaking-topics.js";
import type { SpeakingPart, SpeakingRecord } from "../shared/speaking.js";
import { SpeakingCueCard } from "./SpeakingCueCard.js";
import { SpeakingReview } from "./SpeakingReview.js";
import { Icon } from "./Icon.js";

interface Props { part: SpeakingPart; topic: SpeakingDemoTopic; onExit: () => void }

export function SpeakingDemo({ part, topic, onExit }: Props) {
  const [run, setRun] = useState(0);
  return <DemoPlayer key={run} part={part} topic={topic} onExit={onExit} onReplay={() => setRun(n => n + 1)} />;
}

function DemoPlayer({ part, topic, onExit, onReplay }: Props & { onReplay: () => void }) {
  useI18n();
  const script = demos[topic.demo];
  const turns = script.turns;
  const last = turns[turns.length - 1];
  const duration = last.end + 2;
  const player = useRef<HTMLAudioElement>(null);
  const position = useRef(0);
  const [seconds, setSeconds] = useState(0);
  const [paused, setPaused] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const complete = seconds >= duration;
  const [reduceMotion, setReduceMotion] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);

  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduceMotion(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  // Keep the visual demonstration running even when a browser blocks playback.
  useEffect(() => {
    const audio = player.current;
    if (!audio || paused || complete) return;
    const origin = performance.now() - position.current * 1000;
    let active = true;
    const synchronize = () => { audio.currentTime = position.current; };
    audio.addEventListener("playing", synchronize, { once: true });
    void audio.play().catch(() => { if (active) setQuiet(true); });
    const tick = window.setInterval(() => {
      position.current = Math.min(duration, (performance.now() - origin) / 1000);
      setSeconds(position.current);
    }, 90);
    return () => {
      active = false;
      window.clearInterval(tick);
      audio.removeEventListener("playing", synchronize);
      audio.pause();
    };
  }, [duration, paused, complete]);

  function toggleSound() {
    const audio = player.current;
    if (!audio) return;
    setQuiet(!quiet);
    if (quiet && !paused) {
      audio.currentTime = position.current;
      void audio.play().catch(() => setQuiet(true));
    }
  }

  const first = turns[0];
  const connecting = seconds < first.start;
  const preparing = part === 2 && seconds >= first.end && seconds < turns[1].start;
  const reviewing = seconds >= last.end;
  const current = turns.filter(turn => turn.start <= seconds).at(-1);
  const role = current?.role === "learner" ? t("demo.role.student") : t("demo.role.examiner");
  const status = connecting ? t("demo.status.connecting") : preparing ? t("demo.status.preparing") : reviewing ? t("demo.status.reviewing")
    : current?.role === "learner" ? t("demo.status.answering", { role }) : t("demo.status.asking", { role });
  const stage = connecting ? 0 : reviewing ? 2 : 1;
  const words = current?.text.split(" ") ?? [];
  const progress = current ? Math.min(1, (seconds - current.start) / (current.end - current.start)) : 0;
  const caption = reduceMotion ? current?.text : words.slice(0, Math.max(1, Math.ceil(progress * words.length))).join(" ");
  const talking = current && seconds < current.end && !reviewing && !connecting;
  const level = talking ? .3 + .7 * Math.abs(Math.sin(seconds * 9) * Math.cos(seconds * 3)) : 0;
  const sample = part === 2 ? turns[1].text.split(". ")[0] + "." : turns[1].text;
  const topicTitle = t(topic.titleKey);
  const example: Pick<SpeakingRecord, "part" | "topic" | "feedback" | "lines"> = {
    part, topic: topicTitle, lines: turns.map((turn, i) => ({ id: String(i), role: turn.role, text: turn.text })),
    feedback: { advice: t(script.adviceKey), quote: sample, revision: script.revision, criteria: {
      fluency: { band: 6.5, note: part === 2 ? t("demo.note.fluencyPart2") : t("demo.note.fluencyPart1") },
      vocabulary: { band: 6.5, note: t("demo.note.vocabulary") },
      grammar: { band: 6, note: t("demo.note.grammar") },
      pronunciation: { band: null, note: t("demo.note.pronunciation") },
    } },
  };

  return <section className="page-content speech-page">
    <header className="page-title-row"><div><p className="page-eyebrow" lang="en" translate="no">Speaking · Demo</p><h1>{complete ? t("demo.reviewTitle") : t("demo.title")}</h1>
      <p className="page-subtitle">{t("demo.subtitle")}</p></div></header>
    <audio ref={player} src={"/assets/speaking-demo/" + topic.demo + ".mp3"} preload="auto" muted={quiet} />
    {complete ? <>
      <SpeakingReview record={example} example />
      <div className="speech-actions"><button className="button button-primary" onClick={onReplay}><Icon name="refresh" />{t("demo.replay")}</button>
        <button className="button button-outline" onClick={onExit}>{t("demo.back")}</button></div>
    </> : <article className="speech-panel speech-demo">
      <div className="speech-heading"><div><p className="speech-meta">Part {part}</p><h2>{topicTitle}</h2></div>
        <button className="speech-link" onClick={onExit}>{t("demo.exit")}</button></div>
      <ol className="demo-stages">{[t("demo.stage.connect"), part === 2 ? t("demo.stage.longTurn") : t("demo.stage.questions"), t("demo.stage.review")].map((name, i) =>
        <li key={name} aria-current={i === stage ? "step" : undefined} className={i <= stage ? "reached" : ""}>{name}</li>)}</ol>
      <div className="speech-signal" data-active={talking ? "true" : undefined} data-speaker={talking ? current.role : undefined}>
        <div className="speech-wave" aria-hidden="true">{[.28, .5, .78, .96, 1, .92, .72, .46, .25].map((weight, index) =>
          <i key={index} style={{ transform: "scaleY(" + (.14 + level * weight) + ")" }} />)}</div>
        <span role="status">{paused ? t("demo.paused") : status}</span>
      </div>
      {preparing ? <div className="demo-caption"><strong>{t("demo.preparingCard", { seconds: Math.ceil(turns[1].start - seconds) })}</strong>
        <SpeakingCueCard prompt={topic.prompt} cues={topic.cues} /></div>
      : <div className="demo-caption" key={current?.start ?? "opening"}><strong>{connecting ? t("demo.currentPrompt") : reviewing ? t("demo.currentAnswer") : role}</strong>
        <p lang="en">{connecting ? topic.prompt : caption}</p></div>}
      <progress aria-label={t("demo.progress")} className="demo-progress" max={duration} value={seconds} />
      <div className="speech-actions"><button className="button button-outline" onClick={() => setPaused(value => !value)}>{paused ? t("demo.resume") : t("demo.pause")}</button>
        <button className="button button-outline" aria-pressed={!quiet} onClick={toggleSound}><Icon name="volume" />{quiet ? t("demo.soundOn") : t("demo.mute")}</button></div>
    </article>}
  </section>;
}
