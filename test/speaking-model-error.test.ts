import assert from "node:assert/strict";
import { test } from "node:test";
import { speakingModelError } from "../src/services/speaking-connection.js";

test("model errors expose diagnostic details", () => {
  const eventError = speakingModelError({ type: "error", error: { code: "invalid_request_error", param: "turn_detection.type" } });
  assert.match(eventError, /invalid_request_error, turn_detection\.type/);
  const responseError = speakingModelError({ type: "response.done", response: { id: "1", status: "failed", status_details: { error: { code: "server_error" } } } });
  assert.match(responseError, /server_error/);
  assert.doesNotMatch(speakingModelError({ type: "error", error: { code: "private information" } }), /private information/);
  assert.match(speakingModelError({ type: "error", error: { code: "response", message: "A response is already active." } }), /A response is already active\./);
});
