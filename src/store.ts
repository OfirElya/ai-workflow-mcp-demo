import fs from "node:fs";
import path from "node:path";
import type { ProcessedRecord } from "./schemas.js";
import { ProcessedRecordSchema } from "./schemas.js";

const CSV_COLUMNS: Array<keyof ProcessedRecord> = [
  "id",
  "processedAt",
  "source",
  "category",
  "urgency",
  "company",
  "senderName",
  "senderEmail",
  "amountUsd",
  "dueDate",
  "summary",
  "suggestedAction",
  "confidence",
  "mode",
];

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export class RecordStore {
  private readonly filePath: string | null;
  private records: ProcessedRecord[] = [];

  constructor(filePath?: string) {
    this.filePath = filePath ? path.resolve(filePath) : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) {
      return;
    }
    const raw = fs.readFileSync(this.filePath, "utf8").trim();
    if (!raw) {
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      this.records = parsed
        .map((item) => ProcessedRecordSchema.safeParse(item))
        .filter((res): res is { success: true; data: ProcessedRecord } => res.success)
        .map((res) => res.data);
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) {
      return;
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.records, null, 2), "utf8");
  }

  add(record: ProcessedRecord): ProcessedRecord {
    const validated = ProcessedRecordSchema.parse(record);
    this.records.push(validated);
    this.saveToDisk();
    return validated;
  }

  list(filter?: { category?: ProcessedRecord["category"]; limit?: number }): ProcessedRecord[] {
    let items = [...this.records];
    if (filter?.category) {
      items = items.filter((r) => r.category === filter.category);
    }
    items.reverse();
    if (filter?.limit && filter.limit > 0) {
      items = items.slice(0, filter.limit);
    }
    return items;
  }

  toCsv(filter?: { category?: ProcessedRecord["category"] }): string {
    const rows = this.list(filter);
    const header = CSV_COLUMNS.join(",");
    const body = rows.map((row) =>
      CSV_COLUMNS.map((col) => escapeCsvCell(row[col])).join(","),
    );
    return [header, ...body].join("\n");
  }
}
