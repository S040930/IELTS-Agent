import type { IncomingMessage, ServerResponse } from "node:http";
import { maxAvatarBytes } from "../src/shared/accounts.js";
import type { AccountsStore } from "./accounts-store.js";
import { HttpError } from "./http-error.js";
import { readJson, sendJson } from "./http-json.js";

const maxBase64Length = Math.ceil(maxAvatarBytes / 3) * 4;

export async function handleAccountAvatar(req: IncomingMessage, res: ServerResponse, store: AccountsStore,
  userId: string, version: string | null): Promise<void> {
  switch (req.method ?? "GET") {
    case "GET": {
      const avatar = version && /^[a-f0-9-]{36}$/.test(version) ? await store.avatar(userId, version) : undefined;
      if (!avatar) throw new HttpError("找不到头像。", 404);
      const image = Buffer.from(avatar, "base64");
      res.writeHead(200, {
        "content-type": "image/jpeg",
        "content-length": image.byteLength,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(image);
      return;
    }
    case "PUT": {
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new HttpError("不支持此头像上传格式。", 415);
      const { imageBase64 } = await readJson(req, maxBase64Length + 128);
      if (typeof imageBase64 !== "string") throw new HttpError("请选择有效的头像图片。");
      if (imageBase64.length > maxBase64Length) throw new HttpError("头像图片过大。", 413);
      const image = Buffer.from(imageBase64, "base64");
      if (image.byteLength > maxAvatarBytes) throw new HttpError("头像图片过大。", 413);
      if (image.byteLength < 5 || imageBase64 !== image.toString("base64") ||
        image.readUIntBE(0, 3) !== 0xffd8ff || image.readUInt16BE(image.byteLength - 2) !== 0xffd9) {
        throw new HttpError("无法读取头像图片，请重新选择。");
      }
      sendJson(res, 200, { avatarVersion: await store.saveAvatar(userId, imageBase64) });
      return;
    }
    case "DELETE":
      await store.removeAvatar(userId);
      sendJson(res, 200, { avatarVersion: null });
      return;
    default:
      throw new HttpError("此头像操作不受支持。", 405);
  }
}
