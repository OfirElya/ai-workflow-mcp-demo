import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  createWebhookServer,
  extractDocument,
  RecordStore,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../dist/index.js";

const SAMPLES_DIR = path.resolve(import.meta.dirname, "..", "samples");

describe("Document Extraction Pipeline", () => {
  it("extracts invoice fields accurately in deterministic demo mode", async () => {
    const raw = fs.readFileSync(path.join(SAMPLES_DIR, "sample-invoice.txt"), "utf8");
    const result = await extractDocument(raw, { apiKey: "" });

    assert.equal(result.mode, "demo-deterministic");
    assert.equal(result.data.category, "invoice");
    assert.equal(result.data.amountUsd, 1240.5);
    assert.equal(result.data.dueDate, "2026-12-30");
    assert.equal(result.data.senderEmail, "billing@northwindcloud.example.com");
    assert.equal(result.data.company, "Northwind Cloud Infrastructure LLC");
  });

  it("extracts urgent lead inquiry cleanly", async () => {
    const raw = fs.readFileSync(path.join(SAMPLES_DIR, "sample-lead.txt"), "utf8");
    const result = await extractDocument(raw, { apiKey: "" });

    assert.equal(result.data.category, "lead");
    assert.equal(result.data.urgency, "high");
    assert.equal(result.data.amountUsd, 250);
    assert.equal(result.data.company, "Acme Ops");
  });

  it("rejects empty and oversized payloads", async () => {
    await assert.rejects(() => extractDocument("   ", { apiKey: "" }), /empty/i);
    await assert.rejects(() => extractDocument("x".repeat(25_000), { apiKey: "" }), /maximum/i);
  });
});

describe("HMAC Webhook Security", () => {
  const secret = "whsec_unit_test_secret";

  it("accepts valid signature and rejects tampered payload or stale timestamp", () => {
    const body = JSON.stringify({ text: "Invoice Total: $100" });
    const now = 1_750_000_000;
    const sig = signWebhookPayload(body, secret, now);

    assert.equal(verifyWebhookSignature(body, sig, secret, { nowSeconds: now + 10 }).valid, true);
    assert.equal(
      verifyWebhookSignature(body.replace("100", "999"), sig, secret, { nowSeconds: now + 10 }).valid,
      false,
    );
    assert.equal(
      verifyWebhookSignature(body, sig, secret, { nowSeconds: now + 600, toleranceSeconds: 300 }).valid,
      false,
    );
    assert.equal(verifyWebhookSignature(body, undefined, secret).valid, false);
  });
});

describe("Live HTTP Webhook Server", () => {
  it("handles healthcheck, rejects invalid signatures with 401, and persists valid webhooks", async () => {
    const secret = "whsec_http_test";
    const store = new RecordStore();
    const server = createWebhookServer({ secret, store, extractorConfig: { apiKey: "" } });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);

      const rawBody = JSON.stringify({
        source: "test-webhook",
        text: "Vendor: Beta LLC\nInvoice #12\nTotal: $450.00\nDue Date: 2026-12-31",
      });

      const unauthorized = await fetch(`${baseUrl}/webhooks/intake`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Signature": "t=123,v1=deadbeef" },
        body: rawBody,
      });
      assert.equal(unauthorized.status, 401);

      const validSig = signWebhookPayload(rawBody, secret);
      const ok = await fetch(`${baseUrl}/webhooks/intake`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Signature": validSig },
        body: rawBody,
      });
      assert.equal(ok.status, 200);

      const json = (await ok.json()) as { ok: boolean; record: { category: string; amountUsd: number } };
      assert.equal(json.ok, true);
      assert.equal(json.record.category, "invoice");
      assert.equal(json.record.amountUsd, 450);
      assert.equal(store.list().length, 1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});

describe("Stdio MCP Server Integration", () => {
  it("lists tools and runs extract_document -> list_records -> export_csv over stdio", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-demo-test-"));
    const dataFile = path.join(tmpDir, "records.json");
    const serverScript = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.js");

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverScript],
      env: { ...process.env, DATA_FILE: dataFile, LLM_API_KEY: "" },
    });
    const client = new Client({ name: "pipeline-test-client", version: "1.0.0" });

    try {
      await client.connect(transport);

      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, ["export_csv", "extract_document", "list_records"]);

      const extractRes = await client.callTool({
        name: "extract_document",
        arguments: {
          source: "mcp-test",
          text: "From: Alex <alex@demo.example.com>\nCompany: Orbit Labs\nInterested in a custom MCP server. Budget: $300.",
        },
      });
      const extractText = (extractRes.content as Array<{ type: string; text: string }>)[0].text;
      const extracted = JSON.parse(extractText) as { category: string; amountUsd: number };
      assert.equal(extracted.category, "lead");
      assert.equal(extracted.amountUsd, 300);

      const listRes = await client.callTool({
        name: "list_records",
        arguments: { category: "lead" },
      });
      const listed = JSON.parse(
        (listRes.content as Array<{ type: string; text: string }>)[0].text,
      ) as { count: number };
      assert.equal(listed.count, 1);

      const csvRes = await client.callTool({
        name: "export_csv",
        arguments: {},
      });
      const csv = (csvRes.content as Array<{ type: string; text: string }>)[0].text;
      assert.match(csv, /^id,processedAt,source,category,/);
      assert.match(csv, /Orbit Labs/);
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
