import { localeTag, t, useI18n } from "../i18n/index.js";
import { topicLabel } from "../i18n/labels.js";
import { criteria, speakingBand, type SpeakingFeedback, type SpeakingLine, type SpeakingMockRecord, type SpeakingRecord } from "../shared/speaking.js";

export const dateLabel = (date: string) => new Date(date).toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" });

const criteriaKeys = {
  fluency: "review.criteria.fluency",
  vocabulary: "review.criteria.vocabulary",
  grammar: "review.criteria.grammar",
  pronunciation: "review.criteria.pronunciation",
} as const;

export function Transcript({ lines, example = false, label }: { lines: SpeakingLine[]; example?: boolean; label?: string }) {
  useI18n();
  return <details className="speech-transcript"><summary>{label ?? t("review.transcript")}</summary>
    {lines.length ? <ol>{lines.map(line => <li key={line.id}><strong>{line.role === "examiner" ? t("review.examiner") : example ? t("review.exampleStudent") : t("review.you")}</strong><span lang="en">{line.text}</span></li>)}</ol> : <p>{t("review.transcriptEmpty")}</p>}
  </details>;
}

type ReviewProps = { record: SpeakingRecord; example?: false; topicTitle: string }
  | { record: Pick<SpeakingRecord, "part" | "topic" | "feedback" | "lines">; example: true };

export function SpeakingReview(props: ReviewProps) {
  useI18n();
  const { record, example } = props;
  const feedback = record.feedback;
  return <article className="speech-panel speech-review">
    <header><p className="speech-meta">Part {record.part} · {example ? t("review.demoReview") : dateLabel(props.record.endedAt)}</p><h2>{example ? topicLabel(record.topic) : props.topicTitle}</h2></header>
    <SpeakingFeedbackDetails feedback={feedback} example={example} />
    <Transcript lines={record.lines} example={example} />
  </article>;
}


function SpeakingFeedbackDetails({ feedback, example }: { feedback: SpeakingFeedback | null; example?: boolean }) {
  return feedback ? <>
      <h3>{t("review.priority")}</h3><p>{feedback.advice}</p>
      {feedback.quote && <blockquote lang="en"><small>{example ? t("review.exampleQuote") : t("review.yourQuote")}</small>{feedback.quote}</blockquote>}
      {feedback.revision && <blockquote lang="en"><small>{t("review.revision")}</small>{feedback.revision}</blockquote>}
      <h3>{example ? t("review.exampleBand") : t("review.aiBand")}</h3>
      <dl className="speech-ratings">{(Object.keys(criteria) as (keyof typeof criteria)[]).map(key => {
        const rating = feedback.criteria[key];
        return <div key={key}><dt>{t(criteriaKeys[key])} <strong>{rating.band === null ? t("review.insufficient") : rating.band.toFixed(1)}</strong></dt><dd>{rating.note}</dd></div>;
      })}</dl>
    </> : <p className="speech-meta">{t("review.noFeedback")}</p>;
}

export function SpeakingMockReview({ record }: { record: SpeakingMockRecord }) {
  const { locale } = useI18n();
  const band = record.feedback ? speakingBand(record.feedback) : null;
  return <article className="speech-panel speech-review">
    <header><p className="speech-meta">{dateLabel(record.endedAt)}</p><h2>{t("mock.speakingReview")}</h2></header>
    <p className="speech-mock-band"><span>{t("mock.speakingBand")}</span> <strong>{band === null ? t("mock.speakingBandPending") : band.toFixed(1)}</strong></p>
    <SpeakingFeedbackDetails feedback={record.feedback} />
    {([1, 2, 3] as const).map(part => <Transcript key={part} label={`Part ${part} · ${record.sections[part].title[locale]}`} lines={record.sections[part].lines} />)}
  </article>;
}
