import assert from "node:assert/strict";
import { test } from "node:test";
import { api, setRequestAccount } from "../src/services/api.js";

const sdp = "v=0\r\nm=audio 9 RTP/AVP 0\r\n";
const endpoint = "https://demo.cn-beijing.maas.aliyuncs.com/api/v1/webrtc/realtime?model=qwen3.8-omni-flash-realtime";
const credential = () => ({ mode: "direct", endpoint, token: "st-test", expiresAt: Date.now() + 60_000, callId: "call", voice: "Tina" });

test("direct handshake sends only the ephemeral token to Qwen and preserves usage identity", async t => {
  setRequestAccount("alice");
  t.after(() => setRequestAccount(undefined));
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    const headers = new Headers(init.headers);
    if (url === "/api/speaking/connection") {
      assert.equal(headers.get("x-ielts-account"), "alice");
      return Response.json(credential());
    }
    assert.equal(url, endpoint);
    assert.equal(init.body, sdp);
    assert.equal(init.credentials, "omit");
    assert.equal(headers.get("authorization"), "Bearer st-test");
    assert.equal(headers.has("x-ielts-account"), false);
    assert.equal(init.redirect, "error");
    return new Response(sdp);
  });
  assert.deepEqual(await api.speakingOffer(sdp, new AbortController().signal), { answer: sdp, callId: "call", voice: "Tina" });
  assert.deepEqual(calls, ["/api/speaking/connection", endpoint]);
});

test("proxy and older backends still use the server SDP exchange", async t => {
  for (const status of [200, 404]) {
    t.mock.method(globalThis, "fetch", async (url: string) => url === "/api/speaking/connection"
      ? Response.json({ mode: "proxy" }, { status }) : new Response(sdp, { headers: { "x-ielts-call-id": "proxy-call" } }));
    assert.equal((await api.speakingOffer(sdp, new AbortController().signal)).callId, "proxy-call");
  }
});

test("invalid credentials are never sent and direct failures do not open a second provider session", async t => {
  for (const config of [{ ...credential(), endpoint: "https://attacker.test/api/v1/webrtc/realtime" }, { ...credential(), expiresAt: 0 }]) {
    const requests = t.mock.method(globalThis, "fetch", async () => Response.json(config));
    await assert.rejects(api.speakingOffer(sdp, new AbortController().signal));
    assert.equal(requests.mock.callCount(), 1);
  }
  const requests = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/speaking/connection") return Response.json(credential());
    throw new TypeError("CORS failed with st-test");
  });
  await assert.rejects(api.speakingOffer(sdp, new AbortController().signal), error => error instanceof Error && !error.message.includes("st-test"));
  assert.equal(requests.mock.callCount(), 2);
});

test("cancelling direct negotiation cancels the provider request", async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/speaking/connection") return Response.json(credential());
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      controller.abort();
    });
  });
  await assert.rejects(api.speakingOffer(sdp, controller.signal), { name: "AbortError" });
});
