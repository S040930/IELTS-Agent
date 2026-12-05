import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { initializeAccounts, sqliteQuery } from "../server/accounts-store.js";
import { createLocalApp } from "../server/local-app.js";
import { accountAvatarPath, type Account, type UsageSummary } from "../src/shared/accounts.js";

test("local accounts isolate profiles, learning history and model usage", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ielts-accounts-"));
  const password = "a distinct test password";
  const legacyAccount = { id: crypto.randomUUID(), username: "legacy-learner" };
  const legacyEmailAccount = { id: crypto.randomUUID(), username: "legacy@example.test" };
  const salt = "0".repeat(32);
  const digest = scryptSync(password, salt, 64, { N: 32_768, maxmem: 64 * 1024 * 1024 }).toString("hex");
  const database = new DatabaseSync(join(directory, "accounts.sqlite"));
  try {
    await initializeAccounts(sqliteQuery(database));
    const insert = database.prepare("INSERT INTO ielts_accounts (id, username, password_hash) VALUES (?, ?, ?)");
    for (const account of [legacyAccount, legacyEmailAccount]) insert.run(account.id, account.username, salt + ":" + digest);
    database.prepare(`INSERT INTO ielts_usage_events (user_id, event_id, category, model, input_tokens, output_tokens, cost_usd)
      VALUES (?, 'legacy-event', 'text', 'deepseek-flash', 75, 25, 0.123)`).run(legacyAccount.id);
  } finally { database.close(); }
  const originalEnv = { ...process.env };
  const offer = "v=0\r\nm=audio 9 RTP/AVP 0\r\n";
  Object.assign(process.env, {
    IELTS_AI_BASE_URL: "https://api.deepseek.com", IELTS_AI_MODEL: "deepseek-v4-flash", IELTS_AI_API_KEY: "test",
    IELTS_REALTIME_HOST: "workspace.cn-beijing.maas.aliyuncs.com", DASHSCOPE_API_KEY: "test",
    IELTS_SPEAKING_MODEL: "qwen3.8-omni-flash-realtime",
  });
  let textRequests = 0;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname === "/api/v1/tokens") return Response.json({ token: "st-account-test", expires_at: Math.floor(Date.now() / 1000) + 60 });
    if (url.hostname.endsWith(".maas.aliyuncs.com")) return new Response(offer);
    assert.equal(url.href, "https://api.deepseek.com/chat/completions");
    textRequests++;
    return Response.json({
      choices: [{ message: { content: "Look for evidence in paragraph C." } }],
      model: "deepseek-flash", created: Date.parse("2026-12-02T09:00:00+08:00") / 1_000,
      usage: { prompt_tokens: 120, completion_tokens: 30, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 100 },
    });
  });

  const app = await createLocalApp({ dataDirectory: directory, activities: [] });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
    process.env = originalEnv;
  });

  type Browser = { account: Account; cookie: string };
  function request(path: string, browser?: Browser, method = "GET", body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers = {
      "content-type": typeof body === "string" ? "application/sdp" : "application/json",
      ...(browser && { cookie: browser.cookie, "x-ielts-account": browser.account.id }),
      ...extraHeaders,
    };
    const raw = typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body);
    return new Promise<{ status: number; headers: Map<string, string>; body: any }>((resolve, reject) => {
      const req = {
        method, url: path, headers, socket: { remoteAddress: "127.0.0.1" },
        async *[Symbol.asyncIterator]() { if (raw) yield Buffer.from(raw); },
      } as unknown as IncomingMessage;
      const outgoing = new Map<string, string>();
      let status = 200;
      let sent = false;
      const res = {
        get headersSent() { return sent; },
        setHeader(name: string, value: string) { outgoing.set(name.toLowerCase(), value); },
        writeHead(code: number, headers: Record<string, string>) {
          status = code;
          sent = true;
          for (const [name, value] of Object.entries(headers)) outgoing.set(name.toLowerCase(), value);
        },
        end(content: string) { resolve({ status, headers: outgoing, body: outgoing.get("content-type")?.includes("json") ? JSON.parse(content) : content }); },
        destroy(error: Error) { reject(error); },
      } as unknown as ServerResponse;
      app.server.emit("request", req, res);
    });
  }

  const submitRegistration = (credentials: { username?: string; email?: string }) =>
    request("/api/auth/register", undefined, "POST", { ...credentials, password });
  async function register(username: string, email: string): Promise<Browser> {
    const result = await submitRegistration({ username, email });
    assert.equal(result.status, 201);
    const setCookie = result.headers.get("set-cookie")!;
    assert.match(setCookie, /HttpOnly; SameSite=Strict; Max-Age=604800/);
    return { account: result.body.account, cookie: setCookie.split(";")[0]! };
  }

  assert.equal((await request("/api/bootstrap", undefined, "GET", undefined, { cookie: "ielts_demo_session=legacy" })).status, 401);
  assert.equal((await request("/api/usage")).status, 401);
  assert.equal((await request("/api/speaking/topics")).status, 401);
  assert.equal((await request("/api/auth/session")).body.account, null);
  assert.equal((await submitRegistration({ email: "missing-username@example.test" })).status, 400);
  assert.equal((await submitRegistration({ username: "missing-email" })).status, 400);
  assert.equal((await submitRegistration({ username: "invalid@username", email: "learner@example.test" })).status, 400);
  assert.equal((await submitRegistration({ username: "valid-username", email: "learner@bad..test" })).status, 400);
  const a = await register("Learner-A", "Learner-A+ielts@Example.Test");
  const b = await register("learner-b", "learner-b@example.test");
  const aBank = await request("/api/speaking/topics", a);
  const bBank = await request("/api/speaking/topics", b, "GET", undefined, { "x-ielts-locale": "en" });
  assert.equal(aBank.status, 200);
  assert.equal(bBank.status, 200);
  assert.equal(aBank.headers.get("cache-control"), "no-store");
  assert.deepEqual(aBank.body, bBank.body);
  assert.equal(aBank.body.part1.length, 59);
  assert.equal(aBank.body.cards.length, 95);
  const savedMemory = await request("/api/memory", a, "POST", { scope: "speaking", content: "先给一个例子", active: true });
  assert.equal(savedMemory.status, 200);
  const memoryId = savedMemory.body.id;
  assert.equal((await request("/api/memory", b)).body.memories.length, 0);
  assert.equal((await request("/api/memory/" + memoryId, b, "PUT", { scope: "all", content: "修改", active: true })).status, 404);
  await request("/api/memory/" + memoryId, b, "DELETE");
  assert.equal((await request("/api/speaking/context?topic=家乡", a)).body.memories[0].content, "先给一个例子");
  assert.equal((await request("/api/memory", undefined)).status, 401);
  await request("/api/memory/" + memoryId, a, "PUT", { scope: "speaking", content: "先给一个例子", active: false });
  assert.equal((await request("/api/speaking/context", a)).body.memories.length, 0);
  await request("/api/memory/" + memoryId, a, "DELETE");
  assert.equal((await request("/api/memory", a)).body.memories.length, 0);
  assert.equal(a.account.username, "learner-a");
  assert.equal(a.account.email, "learner-a+ielts@example.test");
  assert.equal((await submitRegistration({ username: " LEARNER-A ", email: "other@example.test" })).status, 409);
  assert.equal((await submitRegistration({ username: "other-learner", email: " LEARNER-A+IELTS@example.test " })).status, 409);
  assert.equal((await submitRegistration({ username: "other-learner", email: " LEGACY@example.test " })).status, 409);
  assert.equal((await request("/api/auth/login", undefined, "POST", { identifier: a.account.username, password: "wrong-password" })).status, 401);
  for (const identifier of [" LEARNER-A+IELTS@EXAMPLE.TEST ", " LEARNER-A "]) {
    const freshLogin = await request("/api/auth/login", undefined, "POST", { identifier, password });
    assert.equal(freshLogin.status, 200);
    assert.deepEqual(freshLogin.body.account, a.account);
  }
  assert.equal((await request("/api/bootstrap", b, "GET", undefined, { "x-ielts-account": a.account.id })).status, 401);

  const legacyLogin = await request("/api/auth/login", undefined, "POST", { identifier: " Legacy-Learner ", password });
  assert.equal(legacyLogin.status, 200);
  assert.deepEqual(legacyLogin.body.account, legacyAccount);
  const legacyUsage = await request("/api/usage", { account: legacyAccount, cookie: legacyLogin.headers.get("set-cookie")!.split(";")[0]! });
  assert.deepEqual(legacyUsage.body.models[0], {
    category: "text", model: "deepseek-flash", responses: 1, inputTokens: 75, outputTokens: 25, costCny: null,
    inputAudioTokens: null, outputAudioTokens: null, missingUsage: 0, missingPrice: 1, missingAudio: 0,
  });
  const oldClient = await request("/api/auth/login", undefined, "POST", { username: legacyAccount.username, password });
  assert.equal(oldClient.status, 200);
  assert.deepEqual(oldClient.body.account, legacyAccount);
  const legacyEmailLogin = await request("/api/auth/login", undefined, "POST", { identifier: legacyEmailAccount.username, password });
  assert.equal(legacyEmailLogin.status, 200);
  assert.deepEqual(legacyEmailLogin.body.account, { ...legacyEmailAccount, email: legacyEmailAccount.username });

  const picture = await readFile(new URL("./fixtures/avatar.jpg", import.meta.url));
  const imageBase64 = picture.toString("base64");
  assert.equal((await request(accountAvatarPath, undefined, "PUT", { imageBase64 })).status, 401);
  assert.equal((await request(accountAvatarPath, a, "PUT", { imageBase64: "YWJj" })).status, 400);
  const upload = await request(accountAvatarPath, a, "PUT", { imageBase64 });
  assert.equal(upload.status, 200);
  const version = upload.body.avatarVersion;
  const avatarUrl = accountAvatarPath + "?v=" + version;
  const avatar = await request(avatarUrl, a);
  assert.equal(avatar.status, 200);
  assert.equal(avatar.headers.get("content-type"), "image/jpeg");
  assert.equal(avatar.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(avatar.body, picture);
  assert.equal((await request(avatarUrl, b)).status, 404);
  assert.equal((await request("/api/auth/session", a)).body.account.avatarVersion, version);
  assert.equal((await request("/api/auth/session", b)).body.account.avatarVersion, undefined);
  const replacement = await request(accountAvatarPath, a, "PUT", { imageBase64 });
  assert.equal(replacement.status, 200);
  assert.notEqual(replacement.body.avatarVersion, version);
  assert.equal((await request(avatarUrl, a)).status, 404);
  assert.deepEqual((await request(accountAvatarPath, a, "DELETE")).body, { avatarVersion: null });
  assert.equal((await request(accountAvatarPath + "?v=" + replacement.body.avatarVersion, a)).status, 404);
  assert.equal((await request("/api/auth/session", a)).body.account.avatarVersion, undefined);

  const aBootstrap = (await request("/api/bootstrap", a)).body;
  const bBootstrap = (await request("/api/bootstrap", b)).body;
  assert.equal(aBootstrap.profile.id, a.account.id);
  assert.equal(bBootstrap.profile.id, b.account.id);
  assert.deepEqual(aBootstrap.activities, bBootstrap.activities);
  const activityId = "sample-reading-green-spaces";
  const attempt = await request("/api/attempts", a, "POST", { activityId, mode: "practice", userId: b.account.id });
  assert.equal(attempt.status, 201);
  const attemptPath = "/api/attempts/" + attempt.body.draft.attemptId;
  assert.equal((await request(attemptPath, a)).status, 200);
  assert.equal((await request(attemptPath, b)).status, 404);
  assert.equal((await request(attemptPath + "/abandon", b, "POST", {})).status, 404);

  const conversationId = "same-key";
  assert.equal((await request("/api/coach", a, "POST", { requestId: crypto.randomUUID(), activityId, questionId: "read-q1", conversationId, message: "Private question" })).status, 200);
  assert.equal(textRequests, 1);
  assert.equal((await request("/api/coach/history?conversationId=same-key", a)).body.messages.length, 2);
  assert.deepEqual((await request("/api/coach/history?conversationId=same-key", b)).body.messages, []);

  const exitAttempt = () => request(attemptPath + "/abandon", a, "POST", {});
  const discarded = await Promise.all([exitAttempt(), exitAttempt()]);
  assert.deepEqual(discarded.map(({ status, body }) => ({ status, body })), [
    { status: 200, body: { ok: true } }, { status: 200, body: { ok: true } },
  ]);
  assert.equal((await request(attemptPath, a)).status, 404);
  assert.equal((await request(attemptPath + "/abandon", b, "POST", {})).status, 404);

  const record = {
    id: crypto.randomUUID(), part: 2, topic: "Private topic", endedAt: new Date().toISOString(),
    lines: [{ id: "one", role: "learner", text: "My private response." }], feedback: null,
  };
  assert.equal((await request("/api/speaking/sessions", a, "POST", record)).status, 200);
  assert.deepEqual((await request("/api/speaking/sessions", b)).body.sessions, []);
  assert.equal((await request("/api/speaking/sessions/" + record.id, b)).status, 404);


  const mockSection = { title: { zh: "公园", en: "Parks" }, lines: record.lines };
  const mockRecord = { id: crypto.randomUUID(), part: 0, topic: "2026-09-12", endedAt: record.endedAt,
    sections: { 1: mockSection, 2: mockSection, 3: mockSection }, feedback: null };
  assert.equal((await request("/api/speaking/sessions", a, "POST", { ...mockRecord, sections: { 1: mockSection, 2: mockSection } })).status, 400);
  const duplicateMock = () => request("/api/speaking/sessions", a, "POST", mockRecord);
  assert.deepEqual((await Promise.all([duplicateMock(), duplicateMock()])).map(result => result.status), [200, 200]);
  assert.equal((await request("/api/speaking/sessions", a)).body.sessions.filter((item: { part: number }) => item.part === 0).length, 1);
  assert.deepEqual((await request("/api/speaking/sessions/" + mockRecord.id, a)).body, mockRecord);
  assert.deepEqual((await request("/api/speaking/sessions", b)).body.sessions, []);
  assert.equal((await request("/api/speaking/sessions/" + mockRecord.id, b)).status, 404);

  const rating = { band: null, note: "证据不足" };
  const feedback = { advice: "补充具体细节", quote: "", revision: "", criteria: { fluency: rating, grammar: rating, vocabulary: rating, pronunciation: rating } };
  await request("/api/speaking/sessions", a, "POST", { ...record, id: crypto.randomUUID(), feedback });
  const autoMemory = (await request("/api/memory", a)).body.memories[0];
  assert.equal(autoMemory.source, "speaking");
  const toggle = await request("/api/memory/" + autoMemory.id, a, "PUT", { ...autoMemory, active: false });
  assert.equal(toggle.body.source, "speaking");
  assert.equal(toggle.body.sourceId, autoMemory.sourceId);
  const edit = await request("/api/memory/" + autoMemory.id, a, "PUT", { ...autoMemory, content: "我确认的学习策略" });
  assert.equal(edit.body.source, "user");
  assert.equal((await request("/api/memory-settings", a, "PUT", { enabled: "no" })).status, 400);
  assert.equal((await request("/api/memory-settings", a, "PUT", { enabled: false })).status, 200);
  assert.equal((await request("/api/memory", a)).body.autoSave, false);
  assert.equal((await request("/api/memory", b)).body.autoSave, true);
  await request("/api/speaking/sessions", a, "POST", { ...record, id: crypto.randomUUID(), feedback });
  assert.equal((await request("/api/memory", a)).body.memories.length, 1);

  const answer = await request("/api/speaking/sdp", a, "POST", offer);
  assert.equal(answer.status, 200);
  const voicePath = "/api/speaking/calls/" + answer.headers.get("x-ielts-call-id") + "/usage";
  assert.equal(((await request("/api/usage", a)).body as UsageSummary).voiceCallsWithoutUsage, 1);
  const voiceEvent = {
    responseId: "resp_billed",
    usage: {
      input_tokens: 120, output_tokens: 80,
      input_tokens_details: { text_tokens: 20, audio_tokens: 100 },
      output_tokens_details: { text_tokens: 30, audio_tokens: 50 },
    },
  };
  assert.equal((await request(voicePath, b, "POST", voiceEvent)).status, 404);
  assert.equal((await request(voicePath, a, "POST", voiceEvent)).status, 200);
  assert.equal((await request(voicePath, a, "POST", voiceEvent)).status, 200);
  assert.equal((await request(voicePath, a, "POST", { responseId: "resp_missing" })).status, 200);

  const usage = (await request("/api/usage", a)).body as UsageSummary;
  assert.equal(usage.voiceCallsWithoutUsage, 0);
  assert.deepEqual(usage.models[0], {
    category: "text", model: "deepseek-flash", responses: 1, inputTokens: 120, outputTokens: 30,
    costCny: 0.0004408, inputAudioTokens: null, outputAudioTokens: null, missingUsage: 0, missingPrice: 0, missingAudio: 0,
  });
  assert.deepEqual(usage.models[1], {
    category: "voice", model: "qwen3.8-omni-flash-realtime", responses: 2, inputTokens: 120, outputTokens: 80,
    costCny: 0.001365, inputAudioTokens: 100, outputAudioTokens: 50, missingUsage: 1, missingPrice: 0, missingAudio: 0,
  });
  assert.deepEqual((await request("/api/usage", b)).body, { models: [], voiceCallsWithoutUsage: 0 });
  const connectionPath = "/api/speaking/connection";
  delete process.env.IELTS_SPEAKING_CONNECTION;
  assert.equal((await request(connectionPath, a, "POST", {})).body.mode, "proxy");
  process.env.IELTS_SPEAKING_CONNECTION = "direct";
  assert.equal((await request(connectionPath, undefined, "POST", {})).status, 401);
  assert.equal((await request(connectionPath, a, "POST", {}, { "sec-fetch-site": "same-site" })).status, 403);
  assert.equal((await request(connectionPath, b, "POST", {}, { "x-ielts-account": a.account.id })).status, 401);
  const direct = await request(connectionPath, a, "POST", {});
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get("cache-control"), "no-store");
  assert.equal(direct.body.token, "st-account-test");
  assert.equal(direct.body.mode, "direct");
  assert.ok(direct.body.endpoint.startsWith("https://workspace.cn-beijing.maas.aliyuncs.com/"));
  const directUsage = "/api/speaking/calls/" + direct.body.callId + "/usage";
  assert.equal((await request(directUsage, b, "POST", voiceEvent)).status, 404);
  assert.equal((await request(directUsage, a, "POST", voiceEvent)).status, 200);
  for (let i = 1; i < 20; i++) assert.equal((await request(connectionPath, a, "POST", {})).status, 200);
  assert.equal((await request(connectionPath, a, "POST", {})).status, 429);
  assert.equal((await request(connectionPath, b, "POST", {})).status, 200);
  assert.equal((await request("/api/auth/logout", a, "POST", {}, { "sec-fetch-site": "same-site" })).status, 403);
  assert.equal((await request("/api/auth/logout", a, "POST", {})).status, 200);
  assert.equal((await request("/api/usage", a)).status, 401);
  assert.deepEqual((await request("/api/auth/session", b)).body.account, b.account);
});
