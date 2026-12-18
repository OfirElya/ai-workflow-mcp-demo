import crypto from "node:crypto";

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
  timestamp?: number;
}

/**
 * Generates a Stripe-style HMAC-SHA256 signature header: `t=<unix_seconds>,v1=<hex_hmac>`.
 */
export function signWebhookPayload(
  rawBody: Buffer | string,
  secret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const payload = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const signedContent = `${timestampSeconds}.${payload}`;
  const digest = crypto
    .createHmac("sha256", secret)
    .update(signedContent, "utf8")
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

/**
 * Verifies an HMAC-SHA256 webhook signature using timing-safe comparison
 * and enforces a replay-protection timestamp tolerance window.
 */
export function verifyWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
  options: { toleranceSeconds?: number; nowSeconds?: number } = {},
): WebhookVerificationResult {
  if (!secret) {
    return { valid: false, reason: "Webhook secret is not configured" };
  }
  if (!signatureHeader) {
    return { valid: false, reason: "Missing X-Webhook-Signature header" };
  }

  const parts = new Map<string, string>();
  for (const segment of signatureHeader.split(",")) {
    const [k, v] = segment.trim().split("=");
    if (k && v) {
      parts.set(k, v);
    }
  }

  const timestampRaw = parts.get("t");
  const signatureHex = parts.get("v1");
  if (!timestampRaw || !signatureHex || !/^\d+$/.test(timestampRaw)) {
    return { valid: false, reason: "Malformed signature header format" };
  }

  const timestamp = Number.parseInt(timestampRaw, 10);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const toleranceSeconds = options.toleranceSeconds ?? 300;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return { valid: false, reason: "Signature timestamp outside allowed tolerance window" };
  }

  const payload = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`, "utf8")
    .digest("hex");

  const providedBuf = Buffer.from(signatureHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: "Invalid HMAC signature" };
  }

  return { valid: true, timestamp };
}
