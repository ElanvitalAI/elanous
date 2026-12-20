import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { join } from 'node:path';

export const JUD_SIGN_OUTBOX_FILE = 'review-outbox/jud-sign.jsonl';

/** OP's review over-cap allowlist (traffic.json reviewOverCapAllow) · null = missing, unreadable or malformed (never a grant). */
export function readOpReviewOverCapAllow(env: NodeJS.ProcessEnv = process.env): number[] | null {
  const path = env.ELANOUS_TRAFFIC_SIGNAL ?? join(homedir(), ...DEFAULT_SEAT_STATE_SEGMENTS, 'OP', 'traffic.json');
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const allow = (value as Record<string, unknown>).reviewOverCapAllow;
    return Array.isArray(allow) && allow.every((number) => Number.isSafeInteger(number) && number > 0) ? allow as number[] : null;
  } catch { return null; }
}
