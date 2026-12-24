import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { dirname, join } from 'node:path';

export const JUD_SIGN_OUTBOX_FILE = 'review-outbox/jud-sign.jsonl';

const trafficPath = (env: NodeJS.ProcessEnv): string =>
  env.ELANOUS_TRAFFIC_SIGNAL ?? join(homedir(), ...DEFAULT_SEAT_STATE_SEGMENTS, 'OP', 'traffic.json');

/** OP's review over-cap allowlist (traffic.json reviewOverCapAllow) · null = missing, unreadable or malformed (never a grant). */
export function readOpReviewOverCapAllow(env: NodeJS.ProcessEnv = process.env): number[] | null {
  const path = trafficPath(env);
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const allow = (value as Record<string, unknown>).reviewOverCapAllow;
    return Array.isArray(allow) && allow.every((number) => Number.isSafeInteger(number) && number > 0) ? allow as number[] : null;
  } catch { return null; }
}

/** The HQ's reasons for a placed review (JSON object PR → reason). A placed body never reads the review host's seat-state. */
export const REVIEW_OVERCAP_REASONS_ENV = 'ELANOUS_REVIEW_OVERCAP_REASONS';

/** REVIEW-CAP-REASON-FROM-LEDGER: why OP allowed one more round = the PR's newest row of review-cap-allow.tsv (time · PR · reason),
 *  the ledger beside traffic.json that the allow tool writes. It names a reason only; the allowlist alone grants the round. */
export function readOpReviewOverCapReason(pr: string | number, env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    if (env.ELANOUS_REVIEW_PLACED === '1') {
      const reason = (JSON.parse(env[REVIEW_OVERCAP_REASONS_ENV] ?? '{}') as Record<string, unknown>)[String(pr)];
      return typeof reason === 'string' && reason.trim() ? reason.trim() : undefined;
    }
    const rows = readFileSync(join(dirname(trafficPath(env)), 'review-cap-allow.tsv'), 'utf8').split('\n')
      .map(line => line.split('\t')).filter(row => row[1] === String(pr));
    return rows.at(-1)?.slice(2).join(' ').trim() || undefined;
  } catch { return undefined; }
}
