import crypto from "node:crypto";
import http from "node:http";
import { extractDocument, type ExtractorConfig } from "./extractor.js";
import { MAX_DOCUMENT_CHARS } from "./schemas.js";
import { verifyWebhookSignature } from "./security.js";
import { RecordStore } from "./store.js";

export interface WebhookServerOptions {
  secret: string;
  store?: RecordStore;
  extractorConfig?: ExtractorConfig;
  maxBodyBytes?: number;
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

function readRawBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const serialized = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(serialized),
  });
  res.end(serialized);
}

/**
 * Creates a hardened HTTP webhook server that reads raw bytes BEFORE parsing JSON
 * so HMAC-SHA256 signature verification matches the exact bytes signed by the sender.
 */
export function createWebhookServer(options: WebhookServerOptions): http.Server {
  const store = options.store ?? new RecordStore(process.env.DATA_FILE);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { status: "ok", timestamp: new Date().toISOString() });
        return;
      }

      if (req.method === "POST" && url.pathname === "/webhooks/intake") {
        const rawBody = await readRawBody(req, maxBodyBytes);
        const signatureHeader =
          typeof req.headers["x-webhook-signature"] === "string"
            ? req.headers["x-webhook-signature"]
            : undefined;

        const verification = verifyWebhookSignature(rawBody, signatureHeader, options.secret);
        if (!verification.valid) {
          sendJson(res, 401, { error: "Unauthorized", reason: verification.reason });
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody.toString("utf8"));
        } catch {
          sendJson(res, 400, { error: "Invalid JSON payload" });
          return;
        }

        const body = parsed as { text?: unknown; source?: unknown };
        if (typeof body.text !== "string" || body.text.trim().length === 0) {
          sendJson(res, 400, { error: "Field `text` must be a non-empty string" });
          return;
        }
        if (body.text.length > MAX_DOCUMENT_CHARS) {
          sendJson(res, 413, {
            error: `Field \`text\` exceeds ${MAX_DOCUMENT_CHARS} characters`,
          });
          return;
        }

        const source =
          typeof body.source === "string" && body.source.trim().length > 0
            ? body.source.trim().slice(0, 100)
            : "webhook";

        const extracted = await extractDocument(body.text, options.extractorConfig);
        const record = store.add({
          id: `rec_${crypto.randomUUID().slice(0, 8)}`,
          source,
          mode: extracted.mode,
          processedAt: new Date().toISOString(),
          ...extracted.data,
        });

        sendJson(res, 200, { ok: true, record });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const statusCode =
        typeof err === "object" &&
        err !== null &&
        "statusCode" in err &&
        typeof (err as { statusCode: unknown }).statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : 500;
      const message = err instanceof Error ? err.message : "Internal server error";
      sendJson(res, statusCode, { error: message });
    }
  });
}

// Start directly when executed as a standalone script
const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"));

if (isMain) {
  const secret = process.env.WEBHOOK_SECRET ?? "dev-local-secret-change-me";
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
  const server = createWebhookServer({ secret });
  server.listen(port, () => {
    console.log(`Webhook server listening on http://127.0.0.1:${port}`);
    console.log(`Healthcheck: GET http://127.0.0.1:${port}/health`);
    console.log(`Intake:      POST http://127.0.0.1:${port}/webhooks/intake`);
  });
}
