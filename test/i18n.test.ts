import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { getLocale, setLocale, translate } from "../src/i18n/index.js";
import { HttpError, errorResponse } from "../server/http-error.js";
import { requestLocale, translateServerMessage } from "../server/i18n.js";

test("switches UI language and interpolates plural and regular messages", () => {
  try {
    assert.equal(getLocale(), "zh");
    assert.equal(translate("nav.today"), "今日");
    assert.equal(translate("library.count", { count: 3 }), "3 份练习");

    setLocale("en");
    assert.equal(getLocale(), "en");
    assert.equal(translate("nav.today"), "Today");
    assert.equal(translate("memory.title"), "Learning memories");
    assert.equal(translate("memory.scope.all"), "All subjects");
    assert.equal(translate("library.count", { count: 1 }), "1 set");
    assert.equal(translate("library.count", { count: 3 }), "3 sets");
    assert.equal(
      translate("home.notePlanned", { minutes: 45, done: 1 }),
      "About 45 minutes planned, 1 done. New evidence will shape tomorrow's plan.",
    );
  } finally {
    setLocale("zh");
  }
});

test("localizes server error bodies only when English is requested", () => {
  assert.deepEqual(errorResponse(new HttpError("这份练习已结束或找不到记录。", 404)), {
    status: 404,
    body: { error: "这份练习已结束或找不到记录。" },
  });
  assert.deepEqual(errorResponse(new HttpError("这份练习已结束或找不到记录。", 404), "en"), {
    status: 404,
    body: { error: "This practice has ended or the record could not be found." },
  });
  assert.equal(translateServerMessage("请求字段「activityId」无效。", "en"), 'The request field "activityId" is invalid.');
  assert.equal(translateServerMessage("学习记忆已达 100 条，请先删除不再需要的记忆。", "en"), "You've reached the 100-memory limit. Delete a memory you no longer need first.");
  assert.equal(errorResponse(new HttpError("自动保存设置无效。"), "en").body.error, "The auto-save setting is invalid.");
  assert.equal(errorResponse(new HttpError("找不到这条学习记忆。", 404), "en").body.error, "This memory could not be found.");
  assert.equal(errorResponse(new HttpError("学习记忆内容或适用科目无效。"), "en").body.error, "The memory content or subject is invalid.");
  assert.equal(errorResponse(new HttpError("未知的中文消息", 409), "en").body.error, "This action conflicts with the current state. Reload and try again.");
});

test("reads the browser locale header and defaults to Chinese", () => {
  const request = (locale?: string) => ({ headers: locale ? { "x-ielts-locale": locale } : {} }) as IncomingMessage;
  assert.equal(requestLocale(request("en")), "en");
  assert.equal(requestLocale(request("zh")), "zh");
  assert.equal(requestLocale(request()), "zh");
});
