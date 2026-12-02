import { useEffect, useMemo, useState } from "react";
import { localeTag, t, useI18n } from "../i18n/index.js";
import { api } from "../services/api.js";
import type { UsageSummary } from "../shared/accounts.js";

export function UsagePanel() {
  const { locale } = useI18n();
  const tokenFormat = useMemo(() => new Intl.NumberFormat(localeTag(locale)), [locale]);
  const cnyFormat = useMemo(() => new Intl.NumberFormat(localeTag(locale), {
    style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 9,
  }), [locale]);
  const [usage, setUsage] = useState<UsageSummary>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    void api.usage(controller.signal).then((value) => {
      if (!controller.signal.aborted) setUsage(value);
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t("usage.readError"));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [revision]);

  return <section className="profile-form profile-edit usage-panel" aria-labelledby="usage-title" aria-busy={loading}>
    <div className="usage-heading">
      <div><h2 id="usage-title">{t("usage.title")}</h2><p className="profile-note">{t("usage.note")}</p></div>
      <button className="button button-soft button-small" type="button" disabled={loading} onClick={() => {
        setError("");
        setLoading(true);
        setRevision((value) => value + 1);
      }}>{t("usage.refresh")}</button>
    </div>
    {error && <p className="login-error" role="alert">{error}</p>}
    {loading && !usage && <p className="profile-note" role="status">{t("usage.loading")}</p>}
    {usage && (["text", "voice"] as const).map((category) => {
      const models = usage.models.filter((model) => model.category === category);
      return <div className="usage-group" key={category}>
        <h3>{t(category === "text" ? "usage.text" : "usage.voice")}</h3>
        {models.length ? models.map((model) => <div className="usage-model" key={model.model}>
          <p className="usage-model-name">{model.model}</p>
          <dl className="usage-values">
            <div><dt>{t("usage.inputTokens")}</dt><dd>{model.missingUsage === model.responses ? "—" : tokenFormat.format(model.inputTokens)}</dd></div>
            <div><dt>{t("usage.outputTokens")}</dt><dd>{model.missingUsage === model.responses ? "—" : tokenFormat.format(model.outputTokens)}</dd></div>
            <div><dt>{t("usage.totalTokens")}</dt><dd>{model.missingUsage === model.responses ? "—" : tokenFormat.format(model.inputTokens + model.outputTokens)}</dd></div>
            {category === "voice" && <>
              <div><dt>{t("usage.inputAudioTokens")}</dt><dd>{model.inputAudioTokens === null ? "—" : tokenFormat.format(model.inputAudioTokens)}</dd></div>
              <div><dt>{t("usage.outputAudioTokens")}</dt><dd>{model.outputAudioTokens === null ? "—" : tokenFormat.format(model.outputAudioTokens)}</dd></div>
            </>}
            <div><dt>{t("usage.listCost")}</dt><dd>{model.costCny === null ? "—" : cnyFormat.format(model.costCny)}</dd></div>
          </dl>
          {model.missingUsage > 0 && <p className="profile-note">{t("usage.missingUsage", { count: model.missingUsage })}</p>}
          {model.missingPrice > 0 && <p className="profile-note">{t("usage.missingPrice", { count: model.missingPrice })}</p>}
          {model.missingAudio > 0 && <p className="profile-note">{t("usage.missingAudio", { count: model.missingAudio })}</p>}
        </div>) : <p className="profile-note">{t("usage.empty")}</p>}
        {category === "voice" && <>
          {usage.voiceCallsWithoutUsage > 0 && <p className="profile-note">{t("usage.voiceMissing", { count: usage.voiceCallsWithoutUsage })}</p>}
          <p className="profile-note">{t("usage.voiceNote")}</p>
        </>}
      </div>;
    })}
  </section>;
}
