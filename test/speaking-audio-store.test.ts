import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BlobSpeakingAudioStore,
  FileSpeakingAudioStore,
  MemorySpeakingAudioStore,
  type BlobSpeakingAudioStoreOptions,
} from "../server/services/speaking-audio-store.js";
import { HttpError } from "../server/http-error.js";

test("file store writes, reads, lists and deletes under its root", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ielts-speaking-audio-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new FileSpeakingAudioStore(root);
  const pathname = "speaking-temp/account/exam/batch-0.bin";
  await store.put(pathname, Buffer.from("first"));
  assert.deepEqual(await store.get(pathname), Buffer.from("first"));
  assert.equal(await store.get("speaking-temp/account/exam/missing.bin"), undefined);

  const listed = await store.list("speaking-temp/account/exam/");
  assert.deepEqual(listed.map(item => item.pathname), [pathname]);
  assert.equal(listed[0]!.bytes, 5);

  await store.delete([pathname]);
  assert.equal(await store.get(pathname), undefined);
  assert.deepEqual(await store.list("speaking-temp/account/exam/"), []);
  await assert.rejects(() => store.put("../outside.bin", Buffer.from("x")));
});

test("memory store mirrors the audio contract", async () => {
  const store = new MemorySpeakingAudioStore();
  await store.put("speaking-temp/a/e/batch-0.bin", Buffer.from("hello"));
  await store.put("speaking-temp/a/e/batch-1.bin", Buffer.from("world"));
  assert.deepEqual(await store.get("speaking-temp/a/e/batch-0.bin"), Buffer.from("hello"));
  assert.deepEqual((await store.list("speaking-temp/a/e/")).map(item => item.pathname).sort(), [
    "speaking-temp/a/e/batch-0.bin", "speaking-temp/a/e/batch-1.bin",
  ]);
  await store.delete(["speaking-temp/a/e/batch-0.bin"]);
  assert.equal(await store.get("speaking-temp/a/e/batch-0.bin"), undefined);
  assert.equal(store.size, 1);
});

test("blob store uses private, overwrite and no-cache options", async () => {
  const calls: Array<{ name: string; pathname?: unknown; options?: Record<string, unknown> }> = [];
  const deps = {
    token: "unit-test-token",
    put: async (pathname: string, _body: unknown, options: Record<string, unknown>) => {
      calls.push({ name: "put", pathname, options });
      return {};
    },
    get: async (pathname: string, options: Record<string, unknown>) => {
      calls.push({ name: "get", pathname, options });
      return { statusCode: 200, stream: new Response(Buffer.from("audio")).body, headers: new Headers(), blob: { pathname } };
    },
    list: async (options: Record<string, unknown>) => {
      calls.push({ name: "list", options });
      return {
        blobs: [{ pathname: "speaking-temp/u/e/batch-0.bin", size: 5, uploadedAt: new Date("2026-01-01T00:00:00Z") }],
        hasMore: false, cursor: undefined,
      };
    },
    delete: async (pathnames: string[], options: Record<string, unknown>) => {
      calls.push({ name: "delete", pathname: pathnames, options });
    },
  } as unknown as BlobSpeakingAudioStoreOptions;
  const store = new BlobSpeakingAudioStore(deps);
  await store.put("speaking-temp/u/e/batch-0.bin", Buffer.from("audio"));
  assert.deepEqual(await store.get("speaking-temp/u/e/batch-0.bin"), Buffer.from("audio"));
  assert.deepEqual((await store.list("speaking-temp/u/e/")).map(item => item.pathname), ["speaking-temp/u/e/batch-0.bin"]);
  await store.delete(["speaking-temp/u/e/batch-0.bin"]);

  const put = calls.find(call => call.name === "put")!;
  assert.equal(put.options!.access, "private");
  assert.equal(put.options!.allowOverwrite, true);
  assert.equal(put.options!.addRandomSuffix, false);
  assert.equal(put.options!.token, "unit-test-token");
  const get = calls.find(call => call.name === "get")!;
  assert.equal(get.options!.access, "private");
  assert.equal(get.options!.useCache, false);
});

test("blob store paginates lists and chunks deletes", async () => {
  const listCalls: Array<Record<string, unknown>> = [];
  const deleteCalls: string[][] = [];
  const deps = {
    token: "unit-test-token",
    list: async (options: Record<string, unknown>) => {
      listCalls.push(options);
      return listCalls.length === 1
        ? { blobs: [{ pathname: "speaking-temp/a", size: 1, uploadedAt: new Date() }], hasMore: true, cursor: "next" }
        : { blobs: [{ pathname: "speaking-temp/b", size: 2, uploadedAt: new Date() }], hasMore: false };
    },
    delete: async (pathnames: string[]) => { deleteCalls.push(pathnames); },
  } as unknown as BlobSpeakingAudioStoreOptions;
  const store = new BlobSpeakingAudioStore(deps);
  assert.deepEqual((await store.list("speaking-temp/")).map(item => item.pathname), ["speaking-temp/a", "speaking-temp/b"]);
  assert.equal(listCalls.length, 2);
  assert.equal(listCalls[1]!.cursor, "next");

  await store.delete(Array.from({ length: 150 }, (_, index) => `speaking-temp/${index}.bin`));
  assert.deepEqual(deleteCalls.map(call => call.length), [100, 50]);
});

test("blob store reports missing configuration when used", async () => {
  const store = new BlobSpeakingAudioStore({ token: "" });
  await assert.rejects(() => store.put("speaking-temp/a.bin", Buffer.from("x")), (error: unknown) =>
    error instanceof HttpError && error.status === 503);
});
