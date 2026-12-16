import test from "node:test";
import assert from "node:assert/strict";
import { parseWebhookPayload } from "./index.js";

test("parseWebhookPayload handles valid json when secret is set", () => {
  process.env.WEBHOOK_SIGNING_SECRET = "sample_test_val";
  const result = parseWebhookPayload('{"event":"deploy"}');
  assert.equal(result.event, "deploy");
});