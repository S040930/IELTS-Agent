export function SpeakingCueCard({ prompt, cues = [] }: { prompt?: string; cues?: readonly string[] }) {
  return <div lang="en" className="speech-cue-card">
    {prompt && <p className="speech-question">{prompt}</p>}
    {cues.length > 0 && <div className="speech-cue-body">
      <p className="speech-cues-lead">You should say:</p>
      <ul className="speech-cues">{cues.slice(0, -1).map(cue => <li key={cue}>{cue}</li>)}</ul>
      <p className="speech-cue-ending">{cues.at(-1)}</p>
    </div>}
  </div>;
}
