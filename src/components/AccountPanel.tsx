import { useRef, useState } from "react";
import { t, useI18n } from "../i18n/index.js";
import { accountAvatarPath, maxAvatarBytes, type Account } from "../shared/accounts.js";
import { api } from "../services/api.js";

const acceptedImages = "image/jpeg,image/png,image/webp";
const maxSourceBytes = 8 * 1024 * 1024;

async function prepareAvatar(file: File): Promise<string> {
  if (!acceptedImages.split(",").includes(file.type)) throw new Error(t("account.avatarType"));
  if (file.size > maxSourceBytes) throw new Error(t("account.avatarSize"));

  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t("account.avatarRead")));
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = source;
  await image.decode().catch(() => { throw new Error(t("account.avatarRead")); });

  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const size = Math.min(side, 256);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context || size === 0) throw new Error(t("account.avatarProcess"));
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, size, size);
  context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
  const data = canvas.toDataURL("image/jpeg", 0.86);
  const prefix = "data:image/jpeg;base64,";
  if (!data.startsWith(prefix)) throw new Error(t("account.avatarProcess"));
  const imageBase64 = data.slice(prefix.length);
  if (imageBase64.length > Math.ceil(maxAvatarBytes / 3) * 4) throw new Error(t("account.avatarTooLarge"));
  return imageBase64;
}

export function AccountAvatar({ account, className }: { account: Account; className: string }) {
  const [failedVersion, setFailedVersion] = useState<string>();
  const version = account.avatarVersion;
  const showImage = version && failedVersion !== version;
  return <span className={`account-avatar ${className}`} aria-hidden="true">
    {account.username.slice(0, 1).toUpperCase()}
    {showImage && <img src={`${accountAvatarPath}?v=${encodeURIComponent(version)}`} alt="" onError={() => setFailedVersion(version)} />}
  </span>;
}

export function AccountPanel({ account, onAvatarChange, onLogout }: {
  account: Account;
  onAvatarChange: (version: string | null) => void;
  onLogout: () => void;
}) {
  useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function updateAvatar(file: File | null) {
    if (busy) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const response = file ? await api.saveAvatar(await prepareAvatar(file)) : await api.removeAvatar();
      onAvatarChange(response.avatarVersion);
      setStatus(file ? t("account.avatarUpdated") : t("account.avatarRemoved"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("account.avatarError"));
    } finally {
      setBusy(false);
    }
  }

  return <section className="account-profile" aria-labelledby="account-name" aria-busy={busy}>
    <AccountAvatar account={account} className="profile-avatar" />
    <div className="account-profile-info">
      <h1 id="account-name">{account.username}</h1>
      {account.email && account.email !== account.username && <p className="account-email">{account.email}</p>}
      <div className="account-avatar-controls">
        <input ref={input} type="file" accept={acceptedImages} aria-label={t("account.chooseAvatar")} hidden onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void updateAvatar(file);
        }} />
        <button className="button button-soft button-small" type="button" disabled={busy} onClick={() => input.current?.click()}>
          {account.avatarVersion ? t("account.changeAvatar") : t("account.uploadAvatar")}
        </button>
        {account.avatarVersion && <button className="button button-outline button-small" type="button" disabled={busy}
          onClick={() => void updateAvatar(null)}>{t("account.removeAvatar")}</button>}
      </div>
      {error ? <p className="avatar-feedback is-error" role="alert">{error}</p> :
        <p className="avatar-feedback" role="status">{busy ? t("account.savingAvatar") : status}</p>}
    </div>
    <button className="button button-outline button-small profile-logout" type="button" onClick={onLogout}>{t("account.logout")}</button>
  </section>;
}
