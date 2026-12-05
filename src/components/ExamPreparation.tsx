import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n/index.js";
import { audioSources, prepareAudio, type AudioProgress, type PreparedAudio } from "../services/audio-cache.js";
import type { ActivityMode, ActivitySummary } from "../shared/domain.js";

export type Preparation = {
  activity: ActivitySummary;
  mode: ActivityMode;
  taskId?: string;
  reviewIds?: string[];
  questionIds?: string[];
  /** View Transition name shared with the library row that opened this page. */
  sharedName?: string;
};

export function ExamPreparation({ preparation, busy, onBack, onStart }: {
  preparation: Preparation;
  busy: boolean;
  onBack: () => void;
  onStart: (durations: number[]) => Promise<boolean>;
}) {
  const { activity, mode, sharedName } = preparation;
  const [activeSharedName, setActiveSharedName] = useState(sharedName);
  useEffect(() => {
    if (!sharedName) {
      setActiveSharedName(undefined);
      return;
    }
    setActiveSharedName(sharedName);
    const timer = window.setTimeout(() => setActiveSharedName(undefined), 400);
    return () => window.clearTimeout(timer);
  }, [sharedName]);
  const listening = activity.pluginId === "listening";
  const mock = mode === "mock";
  const sample = useRef<HTMLAudioElement>(null);
  const [playedSample, setPlayedSample] = useState(false);
  const [soundChecked, setSoundChecked] = useState(false);
  const [durations, setDurations] = useState<number[] | null>(null);
  const [materialError, setMaterialError] = useState("");
  const [soundError, setSoundError] = useState("");
  const [preflightVersion, setPreflightVersion] = useState(0);
  const sources = useMemo(() => audioSources(activity), [activity]);
  const [progress, setProgress] = useState<AudioProgress>({ completed: 0, total: sources.length, bytes: 0 });
  useEffect(() => {
    const controller = new AbortController();
    let prepared: PreparedAudio | undefined;
    setDurations(null);
    setMaterialError("");
    setProgress({ completed: 0, total: sources.length, bytes: 0 });
    void prepareAudio(activity, controller.signal, setProgress).then(value => {
      if (controller.signal.aborted) { value.release(); return; }
      prepared = value;
      setDurations(value.durations);
    }).catch(reason => {
      if (!controller.signal.aborted) setMaterialError(reason instanceof Error ? reason.message : t("audio.cacheFailed"));
    });
    return () => { controller.abort(); prepared?.release(); };
  }, [activity, sources, preflightVersion]);
  useEffect(() => { const audio = sample.current; return () => audio?.pause(); }, []);
  const count = preparation.questionIds?.length ?? preparation.reviewIds?.length ?? activity.questionCount;
  const ready = durations !== null && (!mock || !listening || soundChecked);
  const minutes = listening && durations ? Math.ceil((durations.reduce((sum, value) => sum + value, 0) + (mock ? 120 : 0)) / 60) : mock ? 60 : activity.minutes;

  return <div className="exam-preparation">
    <header className="exam-prep-header"><strong>IELTS <span>{mock ? "Computer mock test" : "Computer practice"}</span></strong><button type="button" onClick={onBack} disabled={busy}>Back</button></header>
    <main className="exam-prep-body">
      <h1>{listening ? "Listening" : "Academic Reading"}</h1>
      <p className="exam-prep-subtitle" data-shared-element={activeSharedName ? "" : undefined} style={activeSharedName ? { viewTransitionName: activeSharedName } : undefined}>{mock ? "Combination paper · assembled from existing parts" : activity.title}</p>
      <div className="exam-prep-facts"><span><strong>{count}</strong> questions</span><span><strong>{mock ? `${minutes} minutes` : "Untimed"}</strong>{mock ? listening ? " including 2 minutes to check" : " in total" : " practice"}</span>{mock && <span><strong>{listening ? 4 : 3}</strong> {listening ? "parts" : "passages"}</span>}</div>
      <section className="exam-prep-instructions"><h2>Instructions</h2>
        <ul>
          <li>{listening ? "Listen to the recordings and answer the questions on screen." : "Read the passages and answer the questions on screen."}</li>
          <li>You can move between questions and mark questions for review.</li>
          <li>You can highlight text, make notes and adjust the text size.</li>
          {mock ? <>
            <li>{listening ? "Each recording is played ONCE only. You cannot pause, replay or skip the recording." : "You have 60 minutes for all three passages. There is no extra time to transfer answers."}</li>
            {listening && <li>After all four recordings, you have 2 minutes to check your answers.</li>}
            <li>The timer continues if you leave this tab or refresh. Your answers are submitted automatically when time is up.</li>
          </> : <li>Practice tools include audio replay, an AI tutor and a resettable elapsed timer. Answers appear after submission.</li>}
        </ul>
      </section>
      {listening && <section className="exam-sound-check"><h2>Sound check</h2><p>Put on your headphones. Play the sample and adjust the volume.</p>
        {/* preload must be applied before src, otherwise the browser starts fetching on mount. */}
        <audio ref={sample} preload="none" src="/assets/garden-workshop.wav" onPlaying={() => setPlayedSample(true)} />
        <div className="exam-sound-controls"><button type="button" onClick={() => { setSoundError(""); void sample.current?.play().catch(() => setSoundError("The sound sample could not be played. Please try again.")); }}>Play Sound</button><label>Volume <input type="range" aria-label="Sound check volume" min="0" max="1" step="0.05" defaultValue="1" onChange={(event) => { if (sample.current) sample.current.volume = Number(event.target.value); }} /></label></div>
        <label className="exam-sound-confirm"><input type="checkbox" checked={soundChecked} disabled={!playedSample} onChange={(event) => setSoundChecked(event.target.checked)} />I can hear the sound clearly{!mock && " (optional for practice)"}</label>
        {soundError && <div className="exam-prep-error" role="alert">{soundError}</div>}
      </section>}
      <div className="exam-preflight-status" role="status">{durations !== null ? t("audio.ready") : materialError ? t("audio.cacheFailed") : t("audio.downloading", { completed: progress.completed, total: progress.total, mb: (progress.bytes / 1048576).toFixed(1) })}</div>
      {materialError && <div className="exam-prep-error" role="alert">{materialError} <button type="button" onClick={() => setPreflightVersion((value) => value + 1)}>{t("audio.retry")}</button></div>}
      <footer className="exam-prep-footer"><p>Your timer starts when you select Start test.</p><button type="button" className="exam-start-button" disabled={!ready || busy} onClick={() => { sample.current?.pause(); void onStart(durations ?? []); }}>{busy ? "Starting…" : mock ? "Start test" : "Start practice"}<span aria-hidden="true"> →</span></button></footer>
    </main>
  </div>;
}
