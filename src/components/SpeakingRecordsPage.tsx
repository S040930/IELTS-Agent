import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t, useI18n } from "../i18n/index.js";
import { partTitle, topicLabel } from "../i18n/labels.js";
import { api, errorMessage } from "../services/api.js";
import type { SpeakingSessionRecord, SpeakingSessionSummary, SpeakingTopicBank } from "../shared/speaking.js";
import { ConfirmDeleteDialog, type DeleteRecordRequest } from "./ConfirmDeleteDialog.js";
import { Icon } from "./Icon.js";
import { SpeakingMockReview, SpeakingReview, dateLabel } from "./SpeakingReview.js";
import "./speaking.css";

type PartFilter = "all" | "0" | "1" | "2" | "3";

export function SpeakingRecordsPage({
  onBack,
  onNotify,
}: {
  onBack: () => void;
  onNotify?: (message: string) => void;
}) {
  const { locale } = useI18n();
  const [sessions, setSessions] = useState<SpeakingSessionSummary[]>([]);
  const [bank, setBank] = useState<SpeakingTopicBank>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [query, setQuery] = useState("");
  const [partFilter, setPartFilter] = useState<PartFilter>("all");
  const [openingId, setOpeningId] = useState("");
  const [selectedRecord, setSelectedRecord] = useState<SpeakingSessionRecord>();
  const [deleteRequest, setDeleteRequest] = useState<DeleteRecordRequest>();
  const [deletingId, setDeletingId] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const selectionVersion = useRef(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    void api
      .speakingHistory()
      .then((value) => {
        if (!active) return;
        setSessions(value.sessions);
        setLoading(false);
      })
      .catch((reason) => {
        if (!active) return;
        setLoadError(errorMessage(reason));
        setLoading(false);
      });
    return () => { active = false; };
  }, [reloadToken]);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .speakingTopics(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setBank(value);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const recordTitle = useCallback((item: SpeakingSessionSummary): string => {
    if (item.part === 0) return t("mock.speaking");
    const matching = (item.part === 1 ? bank?.part1 : bank?.cards)?.find(
      ({ title }) => title.zh === item.topic || title.en === item.topic,
    );
    return matching?.title[locale] ?? topicLabel(item.topic);
  }, [bank, locale]);

  const partSummary = useCallback((item: SpeakingSessionSummary): string => (
    item.part === 0 ? `Part 1–3 · ${t("mock.speaking")}` : `Part ${item.part} · ${partTitle(item.part)}`
  ), []);

  const openRecord = useCallback(async (id: string) => {
    const version = ++selectionVersion.current;
    setOpeningId(id);
    setActionError("");
    try {
      const record = await api.speakingRecord(id);
      if (version === selectionVersion.current) {
        setSelectedRecord(record);
      }
    } catch (reason) {
      if (version === selectionVersion.current) setActionError(errorMessage(reason));
    } finally {
      if (version === selectionVersion.current) setOpeningId("");
    }
  }, []);

  const requestDelete = useCallback((item: SpeakingSessionSummary) => {
    const title = recordTitle(item);
    setDeleteRequest({
      id: item.id,
      title,
      summary: `${partSummary(item)} · ${dateLabel(item.endedAt)}`,
      confirmTitle: t("speakingRecords.confirmTitle"),
      confirmBody: t("speakingRecords.confirmBody"),
    });
  }, [partSummary, recordTitle]);

  const confirmDelete = useCallback(async () => {
    if (!deleteRequest || deletingId) return;
    const target = deleteRequest;
    setDeletingId(target.id);
    setActionError("");
    try {
      await api.deleteSpeaking(target.id);
      setSessions((current) => current.filter((item) => item.id !== target.id));
      setSelectedRecord((current) => (current?.id === target.id ? undefined : current));
      setDeleteRequest(undefined);
      onNotify?.(t("toast.recordDeleted"));
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      setDeletingId("");
    }
  }, [deleteRequest, deletingId, onNotify]);

  const filtering = query.trim() !== "" || partFilter !== "all";
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return sessions.filter((item) => {
      if (partFilter !== "all" && String(item.part) !== partFilter) return false;
      if (!keyword) return true;
      const title = recordTitle(item).toLowerCase();
      const rawTopic = item.topic.toLowerCase();
      const segment = partSummary(item).toLowerCase();
      return title.includes(keyword) || rawTopic.includes(keyword) || segment.includes(keyword);
    });
  }, [partFilter, partSummary, query, recordTitle, sessions]);

  const mockCount = sessions.filter((item) => item.part === 0).length;
  const topicCount = sessions.length - mockCount;
  const resetFilters = () => {
    setPartFilter("all");
    setQuery("");
    searchInputRef.current?.focus();
  };

  if (selectedRecord) {
    const isDeleting = deletingId === selectedRecord.id;
    return (
      <section className="page-content speech-page">
        <header className="page-title-row">
          <div>
            <p className="page-eyebrow" lang="en" translate="no">Speaking review</p>
            <h1>{t("speaking.reviewTitle")}</h1>
            <p className="page-subtitle">{t("speaking.reviewSubtitle")}</p>
          </div>
          <div className="page-actions">
            <button
              type="button"
              className="button button-outline"
              disabled={isDeleting}
              onClick={() => {
                selectionVersion.current++;
                setSelectedRecord(undefined);
                setActionError("");
              }}
            >
              <Icon name="mic" size={15} />
              {t("speakingRecords.backToRecords")}
            </button>
          </div>
        </header>

        {actionError && <p className="speech-notice" role="alert">{actionError}</p>}

        {selectedRecord.part === 0
          ? <SpeakingMockReview record={selectedRecord} />
          : <SpeakingReview record={selectedRecord} topicTitle={recordTitle(selectedRecord)} />}

        <div className="speech-actions">
          <button
            type="button"
            className="button button-outline"
            disabled={isDeleting}
            onClick={() => {
              selectionVersion.current++;
              setSelectedRecord(undefined);
              setActionError("");
            }}
          >
            {t("speakingRecords.backToRecords")}
          </button>
          <button
            type="button"
            className="button button-danger button-small"
            disabled={isDeleting}
            onClick={() => requestDelete(selectedRecord)}
          >
            <Icon name="trash" size={14} />
            {isDeleting ? t("listeningRecords.deleting") : t("listeningRecords.delete")}
          </button>
        </div>

        {deleteRequest && (
          <ConfirmDeleteDialog
            request={deleteRequest}
            deleting={deletingId === deleteRequest.id}
            onCancel={() => { if (!deletingId) setDeleteRequest(undefined); }}
            onConfirm={() => void confirmDelete()}
          />
        )}
      </section>
    );
  }

  return (
    <div className="page-content library-page">
      <header className="page-title-row">
        <div>
          <p className="page-eyebrow" lang="en" translate="no">Speaking records</p>
          <h1>{t("speakingRecords.title")}</h1>
          <p className="page-subtitle">{t("speakingRecords.subtitle")}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="button button-outline" onClick={onBack}>
            <Icon name="mic" size={15} />
            {t("speakingRecords.backToSpeaking")}
          </button>
        </div>
      </header>

      <div className="data-grid entrance">
        <div className="data-stat">
          <span className="icon-tile md tone-speaking"><Icon name="file" /></span>
          <div>
            <span>{t("speakingRecords.statCount")}</span>
            <strong>{t("listeningRecords.statCountValue", { count: sessions.length })}</strong>
          </div>
        </div>
        <div className="data-stat">
          <span className="icon-tile md tone-speaking"><Icon name="mic" /></span>
          <div>
            <span>{t("speakingRecords.statTopics")}</span>
            <strong>{t("listeningRecords.statCountValue", { count: topicCount })}</strong>
          </div>
        </div>
        <div className="data-stat">
          <span className="icon-tile md"><Icon name="chart" /></span>
          <div>
            <span>{t("speakingRecords.statMocks")}</span>
            <strong>{t("listeningRecords.statCountValue", { count: mockCount })}</strong>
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
            placeholder={t("speakingRecords.searchPlaceholder")}
            aria-label={t("speakingRecords.searchAria")}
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
            aria-label={t("speakingRecords.partFilter")}
            value={partFilter}
            data-active={partFilter !== "all" ? "" : undefined}
            onChange={(event) => setPartFilter(event.target.value as PartFilter)}
          >
            <option value="all">{t("speakingRecords.allParts")}</option>
            <option value="1">Part 1 · {partTitle(1)}</option>
            <option value="2">Part 2 · {partTitle(2)}</option>
            <option value="3">Part 3 · {partTitle(3)}</option>
            <option value="0">{t("mock.speaking")}</option>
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

      {(loadError || actionError) && (
        <div className="notice error listening-records-notice" role="alert">
          <Icon name="close" size={16} />
          <span>{loadError || actionError}</span>
          {loadError && (
            <button type="button" className="button button-outline button-small" onClick={() => setReloadToken((value) => value + 1)}>
              {t("speakingRecords.reload")}
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="listening-records-loading" aria-busy="true">
          <span className="skeleton skeleton-block" />
          <span className="skeleton skeleton-block" />
        </div>
      ) : !sessions.length ? (
        <div className="empty-state">
          <Icon name="mic" />
          <h2>{t("speakingRecords.emptyTitle")}</h2>
          <p>{t("speakingRecords.emptyBody")}</p>
          <div style={{ marginTop: 14 }}>
            <button type="button" className="button button-primary button-small" onClick={onBack}>
              {t("speakingRecords.goPractice")} <Icon name="arrow" size={14} />
            </button>
          </div>
        </div>
      ) : !filtered.length ? (
        <div className="empty-state">
          <Icon name="search" />
          <h2>{t("speakingRecords.emptyMatch")}</h2>
          <p>{t("speakingRecords.emptyMatchNote")}</p>
        </div>
      ) : (
        <div className="listening-record-list">
          {filtered.map((item) => {
            const title = recordTitle(item);
            const segment = partSummary(item);
            const dateText = dateLabel(item.endedAt);
            const isOpening = openingId === item.id;
            const isDeleting = deletingId === item.id;
            return (
              <article className="listening-record-row speaking-record-row" key={item.id}>
                <span className="icon-tile sm tone-speaking">
                  <Icon name="mic" size={15} />
                </span>
                <div className="listening-record-copy">
                  <h2 className="listening-record-title">{title}</h2>
                  <p className="listening-record-meta">{segment} · {dateText}</p>
                </div>
                <div className="listening-record-actions">
                  <button
                    type="button"
                    className="text-action"
                    disabled={Boolean(openingId) || isDeleting}
                    onClick={() => void openRecord(item.id)}
                  >
                    {isOpening ? t("speakingRecords.opening") : t("speakingRecords.openReview")}
                    <Icon name="arrow" size={14} />
                  </button>
                  <button
                    type="button"
                    className="record-delete-button"
                    disabled={Boolean(openingId) || isDeleting}
                    aria-label={t("speaking.deleteAria", { title })}
                    title={t("listeningRecords.delete")}
                    onClick={() => requestDelete(item)}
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

      {deleteRequest && (
        <ConfirmDeleteDialog
          request={deleteRequest}
          deleting={deletingId === deleteRequest.id}
          onCancel={() => { if (!deletingId) setDeleteRequest(undefined); }}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </div>
  );
}
