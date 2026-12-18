import {
  ExtractedDocumentSchema,
  MAX_DOCUMENT_CHARS,
  type ExtractedDocument,
} from "./schemas.js";

export interface ExtractorConfig {
  provider?: "openai" | "gemini";
  apiKey?: string;
  model?: string;
  maxRetries?: number;
}

export interface ExtractionOutput {
  data: ExtractedDocument;
  mode: "live-llm" | "demo-deterministic";
}

const SYSTEM_PROMPT = `You extract structured business intake data from raw emails, invoices, or lead messages.
Return ONLY valid JSON matching this exact shape:
{
  "category": "invoice" | "lead" | "support" | "other",
  "senderName": string | null,
  "senderEmail": string | null,
  "company": string | null,
  "summary": string (max 400 chars),
  "amountUsd": number | null,
  "dueDate": "YYYY-MM-DD" | null,
  "urgency": "low" | "medium" | "high",
  "suggestedAction": string (max 300 chars),
  "confidence": number (0 to 1)
}`;

function extractJsonObject(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Model response did not contain a JSON object");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

async function callOpenAiCompatible(
  rawText: string,
  apiKey: string,
  model: string,
): Promise<string> {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: rawText },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI API error (${response.status}): ${await response.text()}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Empty completion returned by OpenAI API");
  }
  return content;
}

async function callGemini(rawText: string, apiKey: string, model: string): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: rawText }] }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini API error (${response.status}): ${await response.text()}`);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const content = payload.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) {
    throw new Error("Empty candidate returned by Gemini API");
  }
  return content;
}

/**
 * Deterministic zero-key extractor used for local demos and automated unit tests
 * when LLM_API_KEY is not configured.
 */
function deterministicFallbackExtract(rawText: string): ExtractedDocument {
  const lower = rawText.toLowerCase();

  const emailMatch = rawText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const fromLine = rawText.match(/^(?:From|Sender|Name)\s*:\s*([^<\r\n]+)/im);
  const companyLine = rawText.match(/^(?:Company|Vendor|Organization)\s*:\s*([^\r\n]+)/im);
  const amountMatch = rawText.match(
    /(?:Total|Amount|Budget|Balance Due)[^$\d]{0,15}\$?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  );
  const dueDateMatch = rawText.match(
    /(?:Due Date|Due|Deadline)\s*:\s*(\d{4}-\d{2}-\d{2})/i,
  );

  let category: ExtractedDocument["category"] = "other";
  if (/(invoice|balance due|payment due|wire transfer|net \d+)/i.test(lower)) {
    category = "invoice";
  } else if (/(quote|budget|interested in|looking to hire|pricing|demo|project)/i.test(lower)) {
    category = "lead";
  } else if (/(error|bug|broken|cannot log in|outage|support|ticket|crash)/i.test(lower)) {
    category = "support";
  }

  const urgency: ExtractedDocument["urgency"] =
    /(urgent|asap|immediately|outage|overdue|today|production down)/i.test(lower)
      ? "high"
      : /(this week|soon|due|deadline|next week)/i.test(lower)
        ? "medium"
        : "low";

  const amountUsd = amountMatch
    ? Number.parseFloat(amountMatch[1].replaceAll(",", ""))
    : null;

  const firstMeaningfulLine =
    rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !/^(From|To|Company|Vendor)\s*:/i.test(line)) ??
    rawText.trim().slice(0, 140);

  const actionByCategory: Record<ExtractedDocument["category"], string> = {
    invoice: "Verify line items, log row to Accounts Payable sheet, and schedule approval.",
    lead: "Draft personalized reply in Gmail Drafts with scope questions and fixed quote.",
    support: "Log issue with reproduction steps in tracker and notify engineering in Slack.",
    other: "Archive summary in intake sheet for weekly human review.",
  };

  return ExtractedDocumentSchema.parse({
    category,
    senderName: fromLine ? fromLine[1].trim() : null,
    senderEmail: emailMatch ? emailMatch[0].toLowerCase() : null,
    company: companyLine ? companyLine[1].trim() : null,
    summary: firstMeaningfulLine.slice(0, 400),
    amountUsd: Number.isFinite(amountUsd) ? amountUsd : null,
    dueDate: dueDateMatch ? dueDateMatch[1] : null,
    urgency,
    suggestedAction: actionByCategory[category],
    confidence: 0.88,
  });
}

export async function extractDocument(
  rawText: string,
  config: ExtractorConfig = {},
): Promise<ExtractionOutput> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Input document cannot be empty");
  }
  if (trimmed.length > MAX_DOCUMENT_CHARS) {
    throw new Error(`Input exceeds maximum allowed length of ${MAX_DOCUMENT_CHARS} characters`);
  }

  const apiKey = config.apiKey ?? process.env.LLM_API_KEY;
  if (!apiKey) {
    return {
      data: deterministicFallbackExtract(trimmed),
      mode: "demo-deterministic",
    };
  }

  const provider = config.provider ?? (process.env.LLM_PROVIDER === "gemini" ? "gemini" : "openai");
  const model =
    config.model ??
    process.env.LLM_MODEL ??
    (provider === "gemini" ? "gemini-2.5-flash" : "gpt-4o-mini");
  const maxRetries = config.maxRetries ?? 2;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const rawJson =
        provider === "gemini"
          ? await callGemini(trimmed, apiKey, model)
          : await callOpenAiCompatible(trimmed, apiKey, model);
      const parsed = extractJsonObject(rawJson);
      const validated = ExtractedDocumentSchema.parse(parsed);
      return { data: validated, mode: "live-llm" };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(
    `Extraction failed after ${maxRetries + 1} attempts: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}
