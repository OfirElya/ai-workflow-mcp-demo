import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocument } from "./extractor.js";
import { signWebhookPayload, verifyWebhookSignature } from "./security.js";
import { RecordStore } from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const samplesDir = path.resolve(__dirname, "..", "samples");

async function main(): Promise<void> {
  const store = new RecordStore();
  const sampleFiles = ["sample-invoice.txt", "sample-lead.txt"];

  console.log("=== 1. Structured Document Extraction (Zod-Validated) ===\n");
  for (const filename of sampleFiles) {
    const raw = fs.readFileSync(path.join(samplesDir, filename), "utf8");
    const result = await extractDocument(raw);
    const record = store.add({
      id: `rec_${crypto.randomUUID().slice(0, 8)}`,
      source: filename,
      mode: result.mode,
      processedAt: new Date().toISOString(),
      ...result.data,
    });
    console.log(`Source: ${filename} (${record.mode})`);
    console.log(JSON.stringify(record, null, 2));
    console.log();
  }

  console.log("=== 2. HMAC-SHA256 Webhook Security Verification ===\n");
  const secret = "whsec_demo_super_secret";
  const payload = JSON.stringify({ source: "stripe-like-webhook", text: "Invoice #99 Total: $195" });
  const sig = signWebhookPayload(payload, secret);
  console.log("Valid signature check:   ", verifyWebhookSignature(payload, sig, secret));
  console.log(
    "Tampered payload check:  ",
    verifyWebhookSignature(payload.replace("195", "999"), sig, secret),
  );
  console.log();

  console.log("=== 3. Google Sheets / CRM-Ready CSV Export ===\n");
  console.log(store.toCsv());
}

main().catch((err) => {
  console.error("Demo failed:", err);
  process.exit(1);
});
