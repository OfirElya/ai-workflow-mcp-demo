# AI Document Intake Pipeline + MCP Server + HMAC Webhook Demo

A minimal, production-hardened TypeScript reference architecture combining:
1. **Structured AI Extraction (`Zod`-validated):** Converts raw emails, invoices, or lead messages into strict JSON (supports live OpenAI or Gemini APIs with retry logic, plus a zero-key deterministic demo mode for instant local testing).
2. **Custom MCP Server (stdio):** Exposes `extract_document`, `list_records`, and `export_csv` tools directly to Claude Desktop, Cursor, or any MCP-compatible AI agent.
3. **Hardened Webhook Intake Server:** Verifies Stripe-style timing-safe `HMAC-SHA256` signatures on the **raw request body** (preventing JSON-parsing signature bugs) with replay-window protection and payload size limits.

```mermaid
flowchart LR
    A["Raw Input (Email / Invoice / Webhook)"] --> B["HMAC-SHA256 Verifier (Raw Body + Replay Guard)"]
    B --> C["AI Extractor (OpenAI / Gemini / Demo Mode)"]
    C --> D["Zod Schema Validator + Retry"]
    D --> E["JSON Record Store"]
    E --> F["CSV Export (Sheets / CRM)"]
    E <--> G["MCP Server (extract_document, list_records, export_csv)"]
```

---

## 30-Second Quickstart (No API Key Needed)

```bash
npm install
npm run demo
npm test
```

- `npm run demo` runs end-to-end against `samples/sample-invoice.txt` and `samples/sample-lead.txt`, verifies valid vs. tampered webhook signatures, and prints Google-Sheets-ready CSV output.
- `npm test` runs the full automated suite, including a live HTTP webhook server test and an end-to-end stdio MCP Client-Server integration test.

---

## Live LLM Mode (Optional)

Copy `.env.example` to `.env` and export your provider credentials:

```bash
cp .env.example .env
export LLM_PROVIDER=openai      # or "gemini"
export LLM_API_KEY=your-api-key
export WEBHOOK_SECRET=$(openssl rand -hex 32)
npm run webhook
```

### Sending a Signed Webhook Request

```bash
# In production, your webhook sender computes:
# X-Webhook-Signature: t=<unix_seconds>,v1=HMAC_SHA256(secret, "<unix_seconds>.<raw_body>")
```

---

## Connecting the MCP Server to Claude Desktop / Cursor

Build once (`npm run build`), then add this to your MCP client config:

```json
{
  "mcpServers": {
    "doc-intake": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/ai-workflow-mcp-demo/dist/mcp-server.js"],
      "env": {
        "DATA_FILE": "/ABSOLUTE/PATH/TO/ai-workflow-mcp-demo/data/records.json"
      }
    }
  }
}
```

### Exposed MCP Tools
- `extract_document` — Extracts validated structured fields (`category`, `senderName`, `senderEmail`, `company`, `amountUsd`, `dueDate`, `urgency`, `suggestedAction`) from raw text and optionally persists the record.
- `list_records` — Lists processed intake records with optional category (`invoice` | `lead` | `support` | `other`) and limit filters.
- `export_csv` — Exports stored records as RFC-4180 CSV ready for Google Sheets, Airtable, or CRM import.

---

## Production Hardening Highlights
- **Raw-body HMAC verification** using `crypto.timingSafeEqual` + 5-minute replay tolerance window.
- **Strict runtime schema validation** via Zod before any record is stored or exported.
- **Bounded payload limits** (`MAX_DOCUMENT_CHARS` + HTTP body size cap) to prevent runaway token costs or memory abuse.
- **Zero vendor lock-in:** Runs in your own accounts using your own API keys.
