import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { TesseractProvider } from '../ocr/tesseract.js';
import type { OcrInput, OcrResult } from '../ocr/types.js';

const raw = parse(readFileSync(new URL('../../graphs/policies/rtcu-screen-ocr-local.yaml', import.meta.url), 'utf8'));
const clamp = (value: unknown, low: number, high: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : high;
export const screenOcrPolicy = {
  requests: new Set<string>((Array.isArray(raw.text_requests) ? raw.text_requests : [])
    .filter((v: unknown): v is string => typeof v === 'string').map((v: string) => v.trim().toLowerCase())),
  minConfidence: clamp(raw.min_confidence, 0, 100),
  budgetMs: clamp(raw.budget_ms, 1, 10000),
  language: typeof raw.language === 'string' ? raw.language : undefined,
};

export interface ScreenOcrRow {
  status: 'accepted' | 'not-text-request' | 'unavailable' | 'low-confidence' | 'empty' | 'timeout' | 'busy' | 'failed';
  rows: number;
  confidence?: number;
  visionCalls: number;
  visionCallsAvoided: number;
}
export type ScreenOcrReader = (input: OcrInput) => Promise<OcrResult>;
const provider = new TesseractProvider();
// A timed-out WASM invocation may still be finishing. Do not queue more work behind it.
let busy = false;
const localReader: ScreenOcrReader = async input => {
  if (busy) throw new Error('OCR_BUSY');
  busy = true;
  try { return await provider.run(input); } finally { busy = false; }
};

export async function readLocalScreenText(textOnly: boolean, bodyBase64: string,
  read: ScreenOcrReader = localReader, languageHint?: string,
): Promise<{ text?: string; row: ScreenOcrRow }> {
  const row: ScreenOcrRow = { status: 'not-text-request', rows: 0, visionCalls: 0, visionCallsAvoided: 0 };
  if (!textOnly) return { row };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => read({ file: Buffer.from(bodyBase64, 'base64'), filename: 'screen.png',
        mimeType: 'image/png', languageHint: languageHint ?? screenOcrPolicy.language })),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), screenOcrPolicy.budgetMs); }),
    ]);
    if (!result) row.status = 'timeout';
    else if (!result.ok) row.status = result.stage === 'unavailable' ? 'unavailable' : 'failed';
    else {
      const text = result.text.trim();
      const confidence = result.raw.confidence;
      if (typeof confidence === 'number' && Number.isFinite(confidence) && confidence >= 0 && confidence <= 100)
        row.confidence = confidence;
      row.rows = text.split(/\r?\n/).filter(line => line.trim()).length;
      row.status = !text ? 'empty' : row.confidence === undefined || row.confidence < screenOcrPolicy.minConfidence
        ? 'low-confidence' : 'accepted';
      if (row.status === 'accepted') {
        row.visionCallsAvoided = 1;
        return { text, row };
      }
    }
  } catch (error) { row.status = error instanceof Error && error.message === 'OCR_BUSY' ? 'busy' : 'failed'; }
  finally { if (timer !== undefined) clearTimeout(timer); }
  return { row };
}
