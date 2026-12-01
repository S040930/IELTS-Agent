import { localeTag, t, useI18n } from "../i18n/index.js";
import { topicLabel } from "../i18n/labels.js";
import { criteria, type SpeakingLine, type SpeakingRecord } from "../shared/speaking.js";

export const dateLabel = (date: string) => new Date(date).toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" });

const criteriaKeys = {
  fluency: "review.criteria.fluency",
  vocabulary: "review.criteria.vocabulary",
  grammar: "review.criteria.grammar",
  pronunciation: "review.criteria.pronunciation",
} as const;

export function Transcript({ lines, example = false }: { lines: SpeakingLine[]; example?: boolean }) {
  useI18n();
  return <details className="speech-transcript"><summary>{t("review.transcript")}</summary>
    {lines.length ? <ol>{lines.map(line => <li key={line.id}><strong>{line.role === "examiner" ? t("review.examiner") : example ? t("review.exampleStudent") : t("review.you")}</strong><span lang="en">{line.text}</span></li>)}</ol> : <p>{t("review.transcriptEmpty")}</p>}
  </details>;
}

type ReviewProps = { record: SpeakingRecord; example?: false }
  | { record: Pick<SpeakingRecord, "part" | "topic" | "feedback" | "lines">; example: true };

export function SpeakingReview(props: ReviewProps) {
  useI18n();
  const { record, example } = props;
  const feedback = record.feedback;
  return <article className="speech-panel speech-review">
    <header><p className="speech-meta">Part {record.part} · {example ? t("review.demoReview") : dateLabel(props.record.endedAt)}</p><h2>{topicLabel(record.topic)}</h2></header>
    {feedback ? <>
      <h3>{t("review.priority")}</h3><p>{feedback.advice}</p>
      {feedback.quote && <blockquote lang="en"><small>{example ? t("review.exampleQuote") : t("review.yourQuote")}</small>{feedback.quote}</blockquote>}
      {feedback.revision && <blockquote lang="en"><small>{t("review.revision")}</small>{feedback.revision}</blockquote>}
      <h3>{example ? t("review.exampleBand") : t("review.aiBand")}</h3>
      <dl className="speech-ratings">{(Object.keys(criteria) as (keyof typeof criteria)[]).map(key => {
        const rating = feedback.criteria[key];
        return <div key={key}><dt>{t(criteriaKeys[key])} <strong>{rating.band === null ? t("review.insufficient") : rating.band.toFixed(1)}</strong></dt><dd>{rating.note}</dd></div>;
      })}</dl>
    </> : <p className="speech-meta">{t("review.noFeedback")}</p>}
    <Transcript lines={record.lines} example={example} />
  </article>;
}
