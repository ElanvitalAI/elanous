// Observation: one durable verification row per batch. Judgment: explicit spawn outcome plus
// the batch door's result. Recovery: confirmed non-launches use the owner's capped refusal retry.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchLogDoc } from './repair-attempt.js';

export type LaunchOutcome = { ok: true; pid: number } | { ok: false; detail: string };
export const LAUNCH_OUTCOME = 'launch-outcome.json';
export const LAUNCH_VERIFICATION = 'launch-verification.json';

export function recordLaunchOutcome(dir: string, outcome: LaunchOutcome): void {
  writeFileSync(join(dir, LAUNCH_OUTCOME), JSON.stringify(outcome) + '\n');
}

/** Only explicit failed-spawn evidence proves non-launch; absence, silence and malformed data do not. */
export function failedLaunch(dir: string): string | null {
  try {
    const row = JSON.parse(readFileSync(join(dir, LAUNCH_OUTCOME), 'utf8'));
    return row?.ok === false && typeof row.detail === 'string' && row.detail.trim() ? row.detail : null;
  } catch { return null; }
}

export function verifyRepairLaunch(dir: string, at: string): void {
  let text: string;
  try { text = readFileSync(join(dir, 'batch.log'), 'utf8'); }
  catch (e) {
    // Missing log is compatible with failure to open it. Any other read failure is unknown.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return;
    text = '';
  }
  const doc = batchLogDoc(text);
  const failed = failedLaunch(dir);
  const status = doc?.envelopes.length ? 'confirmed' : failed && !text.trim() ? 'not-launched' : 'unconfirmed';
  const row = { status, evidence: doc?.envelopes.length ? 'batch-result' : status === 'not-launched' ? failed : 'no batch result yet' };
  const path = join(dir, LAUNCH_VERIFICATION);
  try {
    const old = JSON.parse(readFileSync(path, 'utf8'));
    if (old.status === row.status && old.evidence === row.evidence) return;
  } catch { /* first observation or unreadable row: replace with current evidence */ }
  writeFileSync(path, JSON.stringify({ at, ...row }) + '\n');
}
