import { createHash } from 'node:crypto';
import { parseFailureAttempts } from '../../../scripts/review-pregate-parser.js';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function readPregateRed(ref: string) {
  try {
    const row = JSON.parse(ref.slice(ref.indexOf('{'))) as Record<string, unknown>;
    if (row.status === 'RED' && typeof row.receipt === 'string' &&
        /^\/(?:[\w.-]+\/)*receipt\.json$/.test(row.receipt) &&
        typeof row.receiptSha256 === 'string' && /^[a-f0-9]{64}$/.test(row.receiptSha256)) {
      return { path: row.receipt, digest: row.receiptSha256 };
    }
  } catch { /* no usable receipt pointer */ }
  return null;
}

function onlyBunTimeouts(raw: string): boolean {
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const summary = [...clean.matchAll(/^[ \t]*(\d+) fail[ \t]*\r?$/gm)];
  const count = Number(summary[0]?.[1]);
  return summary.length === 1 && count > 0 &&
    !/^[ \t]*(?:error:|# Unhandled error|[1-9]\d* errors?[ \t]*\r?$)/im.test(clean) &&
    parseFailureAttempts(clean).length === count && parseFailureAttempts(clean, 'timeout').length === count;
}

export function classifyPregateRed(
  digest: string, receipt: string, focused: string, pr: number, head: string | null | undefined,
): 'timeout-only' | 'defect' | 'unreadable' {
  if (sha256(receipt) !== digest) return 'unreadable';
  try {
    const row = JSON.parse(receipt) as {
      status?: string; pr?: number; head?: string; failure?: string;
      steps?: Array<{ name: string; exit?: number }>; rawSha256?: Record<string, string>;
    };
    if (!head || row.head !== head || row.pr !== pr || row.status !== 'RED') return 'unreadable';
    if (row.failure !== 'focused_RED' && row.failure !== 'FOCUSED_NEW_FAILURE') return 'defect';
    const failed = row.steps?.filter(step => step.exit !== 0) ?? [];
    if (!failed.some(step => step.name === 'focused' && step.exit === 1) ||
        failed.some(step => !['focused', 'baseline-focused'].includes(step.name))) return 'defect';
    if (sha256(focused) !== row.rawSha256?.['focused.raw']) return 'unreadable';
    return onlyBunTimeouts(focused) ? 'timeout-only' : 'defect';
  } catch { return 'unreadable'; }
}
