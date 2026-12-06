import { useEffect } from "react";
import { t } from "../i18n/index.js";
import { Icon } from "./Icon.js";

export interface DeleteRecordRequest {
  id: string;
  title: string;
  summary: string;
  confirmTitle: string;
  confirmBody: string;
  onDeleted?: () => void;
}

export function ConfirmDeleteDialog({
  request,
  deleting,
  onCancel,
  onConfirm,
}: {
  request: DeleteRecordRequest;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleting) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleting, onCancel]);

  return (
    <div className="confirm-overlay" role="presentation" onClick={() => { if (!deleting) onCancel(); }}>
      <div
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-busy={deleting}
        aria-labelledby="delete-record-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="confirm-dialog-head">
          <span className="confirm-dialog-badge" aria-hidden="true"><Icon name="trash" size={16} /></span>
          <div>
            <h2 id="delete-record-title">{request.confirmTitle}</h2>
            <p className="confirm-dialog-target">{request.title}</p>
            <p className="confirm-dialog-meta">{request.summary}</p>
          </div>
        </div>
        <p className="confirm-dialog-body">{request.confirmBody}</p>
        <div className="confirm-dialog-actions">
          <button type="button" className="button button-outline button-small" autoFocus disabled={deleting} onClick={onCancel}>
            {t("listeningRecords.cancel")}
          </button>
          <button type="button" className="button button-danger button-small" disabled={deleting} onClick={onConfirm}>
            {deleting ? t("listeningRecords.deleting") : t("listeningRecords.confirmDelete")}
          </button>
        </div>
      </div>
    </div>
  );
}
