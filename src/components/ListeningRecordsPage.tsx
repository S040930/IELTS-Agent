import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localeTag, t, useI18n } from "../i18n/index.js";
import { difficultyLabel, modeLabel } from "../i18n/labels.js";
import { api, errorMessage } from "../services/api.js";
import type { ActivityMode, SectionAttemptSummary } from "../shared/domain.js";
import type { DeleteRecordRequest } from "./ConfirmDeleteDialog.js";
import { Icon } from "./Icon.js";

export type DeleteAttemptRequest = DeleteRecordRequest;

const percent = (value: number, total: number) => (total ? Math.round((value / total) * 100) : 0);

function cleanRecordTitle(section: "reading" | "listening", title: string, part?: 1 | 2 | 3 | 4): string {
  return section === "listening" && part ? title.replace(new RegExp(`^(?:\\d+\\.\\s*)?P${part}\\s+`, "i"), "") : title;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return t("listeningRecords.seconds", { count: seconds });
  return t("common.minutes", { count: Math.max(1, Math.round(seconds / 60)) });
}

function formatSubmittedAt(iso: string): string {
  return new Date(iso).toLocaleString(localeTag(), {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function SectionRecordsPage({
  section,
  busy,
  pendingAttempt,
  deletingAttemptId,
  onBack,
  onOpenAttempt,
  onRequestDelete,
}: {
  section: "reading" | "listening";
  busy: boolean;
  pendingAttempt: string;
  deletingAttemptId?: string;
  onBack: () => void;
  onOpenAttempt: (attemptId: string) => void;
  onRequestDelete: (request: DeleteRecordRequest) => void;
}) {
  const { locale } = useI18n();
  const [records, setRecords] = useState<SectionAttemptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [query, setQuery] = useState("");
  const [modeFilter, setModeFilter] = useState<"all" | ActivityMode>("all");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isReading = section === "reading";
  const icon = isReading ? "book" : "headphones";
  const toneClass = isReading ? "tone-reading" : "tone-listening";

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    void api
      .sectionRecords(section, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setRecords(value.records);
        setLoading(false);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setLoadError(errorMessage(reason));
        setLoading(false);
      });
    return () => controller.abort();
  }, [locale, reloadToken, section]);

  const removeRecord = useCallback((attemptId: string) => {
    setRecords((current) => current.filter((item) => item.attemptId !== attemptId));
  }, []);

  const filtering = query.trim() !== "" || modeFilter !== "all";
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return records.filter((item) => {
      if (modeFilter !== "all" && item.mode !== modeFilter) return false;
      if (!keyword) return true;
      const title = cleanRecordTitle(section, item.activityTitle, item.part).toLowerCase();
      const rawTitle = item.activityTitle.toLowerCase();
      const modeText = modeLabel(item.mode).toLowerCase();
      const partText = item.part ? (isReading ? `passage ${item.part}` : `part ${item.part}`) : "";
      return title.includes(keyword) || rawTitle.includes(keyword) || modeText.includes(keyword) || partText.includes(keyword);
    });
  }, [isReading, modeFilter, query, records, section]);

  const totalScore = records.reduce((sum, item) => sum + item.score, 0);
  const totalQuestions = records.reduce((sum, item) => sum + item.total, 0);
  const resetFilters = () => {
    setModeFilter("all");
    setQuery("");
    searchInputRef.current?.focus();
  };

  return (
    <div className="page-content library-page">
      <header className="page-title-row">
        <div>
          <p className="page-eyebrow" lang="en" translate="no">{isReading ? "Reading records" : "Listening records"}</p>
          <h1>{t(isReading ? "readingRecords.title" : "listeningRecords.title")}</h1>
          <p className="page-subtitle">{t(isReading ? "readingRecords.subtitle" : "listeningRecords.subtitle")}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="button button-outline" onClick={onBack}>
            <Icon name={icon} size={15} />
            {t(isReading ? "readingRecords.backToReading" : "listeningRecords.backToListening")}
          </button>
        </div>
      </header>

      <div className="data-grid entrance">
        <div className="data-stat">
          <span className={"icon-tile md " + toneClass}><Icon name="file" /></span>
          <div>
            <span>{t("listeningRecords.statCount")}</span>
            <strong>{t("listeningRecords.statCountValue", { count: records.length })}</strong>
          </div>
        </div>
        <div className="data-stat">
          <span className="icon-tile md tone-reading"><Icon name="circle-check" /></span>
          <div>
            <span>{t("listeningRecords.statCorrect")}</span>
            <strong>{totalScore + " / " + totalQuestions}</strong>
          </div>
        </div>
        <div className="data-stat">
          <span className="icon-tile md"><Icon name="chart" /></span>
          <div>
            <span>{t("listeningRecords.statAccuracy")}</span>
            <strong>{totalQuestions ? percent(totalScore, totalQuestions) + "%" : t("profile.noRecord")}</strong>
          </div>
        </div>
      </div>

      <div className="library-toolbar listening-records-toolbar">
        <div className="search-field">
          <Icon name="search" size={17} />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t(isReading ? "readingRecords.searchPlaceholder" : "listeningRecords.searchPlaceholder")}
            aria-label={t(isReading ? "readingRecords.searchAria" : "listeningRecords.searchAria")}
          />
          {query && (
            <button
              type="button"
              className="search-clear"
              aria-label={t("library.clearSearch")}
              title={t("library.clearSearch")}
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
            >
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
        <div className="library-select">
          <select
            aria-label={t("listeningRecords.modeFilter")}
            value={modeFilter}
            data-active={modeFilter !== "all" ? "" : undefined}
            onChange={(event) => setModeFilter(event.target.value as "all" | ActivityMode)}
          >
            <option value="all">{t("listeningRecords.allModes")}</option>
            <option value="practice">{modeLabel("practice")}</option>
            <option value="mock">{modeLabel("mock")}</option>
            <option value="review">{modeLabel("review")}</option>
          </select>
        </div>
        <div className="library-summary">
          <span className="library-count" role="status">{t("listeningRecords.count", { count: filtered.length })}</span>
          {filtering && (
            <button type="button" className="text-action" onClick={resetFilters}>
              {t("library.clearFilters")}
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="notice error listening-records-notice" role="alert">
          <Icon name="close" size={16} />
          <span>{loadError}</span>
          <button type="button" className="button button-outline button-small" onClick={() => setReloadToken((value) => value + 1)}>
            {t("listeningRecords.reload")}
          </button>
        </div>
      )}

      {loading ? (
        <div className="listening-records-loading" aria-busy="true">
          <span className="skeleton skeleton-block" />
          <span className="skeleton skeleton-block" />
        </div>
      ) : !records.length ? (
        <div className="empty-state">
          <Icon name={icon} />
          <h2>{t(isReading ? "readingRecords.emptyTitle" : "listeningRecords.emptyTitle")}</h2>
          <p>{t(isReading ? "readingRecords.emptyBody" : "listeningRecords.emptyBody")}</p>
          <div style={{ marginTop: 14 }}>
            <button type="button" className="button button-primary button-small" onClick={onBack}>
              {t(isReading ? "readingRecords.goPractice" : "listeningRecords.goPractice")} <Icon name="arrow" size={14} />
            </button>
          </div>
        </div>
      ) : !filtered.length ? (
        <div className="empty-state">
          <Icon name="search" />
          <h2>{t("listeningRecords.emptyMatch")}</h2>
          <p>{t("listeningRecords.emptyMatchNote")}</p>
        </div>
      ) : (
        <div className="listening-record-list">
          {filtered.map((item) => {
            const title = cleanRecordTitle(section, item.activityTitle, item.part);
            const dateText = formatSubmittedAt(item.submittedAt);
            const meta = [
              modeLabel(item.mode),
              item.part ? t(isReading ? "part.reading" : "part.listening", { part: item.part }) : undefined,
              item.difficulty ? difficultyLabel(item.difficulty) : undefined,
              item.hintedCount > 0 ? t("listeningRecords.hinted", { count: item.hintedCount }) : undefined,
              item.durationSeconds ? formatDuration(item.durationSeconds) : undefined,
              dateText,
            ].filter(Boolean);
            const isOpening = pendingAttempt === item.attemptId;
            const isDeleting = deletingAttemptId === item.attemptId;
            return (
              <article className="listening-record-row" key={item.attemptId}>
                <span className={"icon-tile sm " + toneClass}>
                  <Icon name={icon} size={15} />
                </span>
                <div className="listening-record-copy">
                  <h2 className="listening-record-title">
                    {title}
                    {item.sample && <span className="sample-chip">{t("library.sample")}</span>}
                  </h2>
                  <p className="listening-record-meta">{meta.join(" · ")}</p>
                </div>
                <div className="listening-record-score">
                  <strong>{item.score} / {item.total}</strong>
                  <small>{percent(item.score, item.total)}%</small>
                </div>
                <div className="listening-record-actions">
                  <button
                    type="button"
                    className="text-action"
                    disabled={busy || isDeleting}
                    onClick={() => onOpenAttempt(item.attemptId)}
                  >
                    {isOpening ? t("home.opening") : t("home.viewReview")}
                    <Icon name="arrow" size={14} />
                  </button>
                  <button
                    type="button"
                    className="record-delete-button"
                    disabled={busy || isDeleting}
                    aria-label={t(isReading ? "readingRecords.deleteAria" : "listeningRecords.deleteAria", { title })}
                    title={t("listeningRecords.delete")}
                    onClick={() =>
                      onRequestDelete({
                        id: item.attemptId,
                        title,
                        summary: `${modeLabel(item.mode)} · ${item.score} / ${item.total} · ${dateText}`,
                        confirmTitle: t(isReading ? "readingRecords.confirmTitle" : "listeningRecords.confirmTitle"),
                        confirmBody: t(isReading ? "readingRecords.confirmBody" : "listeningRecords.confirmBody"),
                        onDeleted: () => removeRecord(item.attemptId),
                      })
                    }
                  >
                    <Icon name="trash" size={14} />
                    <span>{isDeleting ? t("listeningRecords.deleting") : t("listeningRecords.delete")}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ListeningRecordsPage(props: {
  busy: boolean;
  pendingAttempt: string;
  deletingAttemptId?: string;
  onBack: () => void;
  onOpenAttempt: (attemptId: string) => void;
  onRequestDelete: (request: DeleteRecordRequest) => void;
}) {
  return <SectionRecordsPage section="listening" {...props} />;
}
