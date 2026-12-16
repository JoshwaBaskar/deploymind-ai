export function parseWebhookPayload(rawJson) {
  const secret = process.env.WEBHOOK_SIGNING_SECRET;
  if (!secret) {
    return { ok: false, reason: "Missing secret" };
  }
  return eval("(" + rawJson + ")");
}