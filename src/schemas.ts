import { z } from "zod";

export const DocumentCategorySchema = z.enum(["invoice", "lead", "support", "other"]);
export const UrgencySchema = z.enum(["low", "medium", "high"]);

export const ExtractedDocumentSchema = z.object({
  category: DocumentCategorySchema,
  senderName: z.string().min(1).nullable(),
  senderEmail: z.string().email().nullable(),
  company: z.string().min(1).nullable(),
  summary: z.string().min(1).max(400),
  amountUsd: z.number().nonnegative().nullable(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  urgency: UrgencySchema,
  suggestedAction: z.string().min(1).max(300),
  confidence: z.number().min(0).max(1),
});

export type ExtractedDocument = z.infer<typeof ExtractedDocumentSchema>;

export const ProcessedRecordSchema = ExtractedDocumentSchema.extend({
  id: z.string().min(1),
  source: z.string().min(1),
  mode: z.enum(["live-llm", "demo-deterministic"]),
  processedAt: z.string().datetime(),
});

export type ProcessedRecord = z.infer<typeof ProcessedRecordSchema>;

export const MAX_DOCUMENT_CHARS = 20_000;
