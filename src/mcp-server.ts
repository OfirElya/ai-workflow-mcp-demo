import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { extractDocument } from "./extractor.js";
import { DocumentCategorySchema } from "./schemas.js";
import { RecordStore } from "./store.js";

const store = new RecordStore(process.env.DATA_FILE);

const server = new McpServer({
  name: "ai-doc-intake-mcp",
  version: "1.0.0",
});

server.registerTool(
  "extract_document",
  {
    title: "Extract Structured Document",
    description:
      "Extracts validated JSON fields (category, sender, amount, due date, urgency, suggested action) from raw email, invoice, or lead text.",
    inputSchema: {
      text: z.string().min(1).describe("Raw email, invoice, or lead text to extract."),
      source: z.string().optional().describe("Optional source label (e.g., gmail, webhook, pdf)."),
      save: z.boolean().optional().describe("Persist extracted record to store (default: true)."),
    },
  },
  async ({ text, source, save }) => {
    const extracted = await extractDocument(text);
    const shouldSave = save ?? true;
    const record = {
      id: `rec_${crypto.randomUUID().slice(0, 8)}`,
      source: source?.trim() || "mcp",
      mode: extracted.mode,
      processedAt: new Date().toISOString(),
      ...extracted.data,
    };

    const finalRecord = shouldSave ? store.add(record) : record;
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(finalRecord, null, 2),
        },
      ],
    };
  },
);

server.registerTool(
  "list_records",
  {
    title: "List Processed Records",
    description: "Lists processed intake records with optional category and limit filters.",
    inputSchema: {
      category: DocumentCategorySchema.optional().describe("Optional category filter."),
      limit: z.number().int().positive().max(100).optional().describe("Max number of records."),
    },
  },
  async ({ category, limit }) => {
    const records = store.list({ category, limit });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ count: records.length, records }, null, 2),
        },
      ],
    };
  },
);

server.registerTool(
  "export_csv",
  {
    title: "Export Records as CSV",
    description: "Exports processed intake records as RFC-4180 CSV ready for Google Sheets or CRM import.",
    inputSchema: {
      category: DocumentCategorySchema.optional().describe("Optional category filter."),
    },
  },
  async ({ category }) => {
    const csv = store.toCsv({ category });
    return {
      content: [
        {
          type: "text",
          text: csv,
        },
      ],
    };
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("MCP server fatal error:", err);
  process.exit(1);
});
