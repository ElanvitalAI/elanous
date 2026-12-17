// RATCHET-PREFLIGHT-RAW-EVIDENCE (0.4.18 · OP 12-17 04:4x «관측 → 인지»).
// S: 12-17 03:43–03:46 KST six land refusals read only «STOP preflight rc=1» (three named a test, three nothing) — the cause of a
//    ratchet test that passes 3/3 alone (runL8ShadowQueue · SIM-WORLD expect tables) could not be read from the ledger afterwards.
// C: the land command's output already carries it (RATCHET_TEST lines = the failing test's error / Expected / Received context ·
//    the RATCHET_PREFLIGHT result line = host · fallbackFrom), but the refused row kept a 480-char title summary only.
// A: the refused row of a ratchet-preflight / test-interference refusal carries `raw` — the assertion lines, the output's last 40
//    lines, the host that ran it and how many lands were in flight at that moment. A recurrence then names its cause in the row.
// 세 얼굴: 관측 = land-graph ledger `refused` row `.raw` · 판단 근거 = the land command output (no new probe) · 수복과 인계 = the row
//   is the evidence an autopsy / the owner reads (no behaviour change: classification and cards are as before).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { LedgerRow } from './land-graph.js';

export interface RatchetRawEvidence {
  /** error / Expected / Received / diff / (fail) lines of the failing tests (RATCHET_TEST prefix dropped) */
  readonly assert: readonly string[];
  /** the last non-empty output lines */
  readonly tail: readonly string[];
  /** the host the preflight ran on (RATCHET_PREFLIGHT … host=) · null = the output did not name one */
  readonly host: string | null;
  /** the host it fell back from (bundle copy failed there) · absent = none */
  readonly fallbackFrom?: string;
  /** other lands in flight when this one was refused · null = not counted. An information line, not a measure: the ledger's open
   *  `landing` rows inside the land-run window (one never closed counts until the window ends). */
  readonly concurrent: number | null;
}

export const RAW_TAIL_LINES = 40;            // OP 12-17 04:4x: «stderr 꼬리 40줄»
const ASSERT_LINES = 24;
const LINE_CHARS = 240;                     // a clipped line is at most this many code points, the ellipsis included

const ASSERT_RX = /^(?:error:|expect\(|Expected|Received|\s*[-+] |\(fail\)|\s+at .*\.test\.[cm]?[jt]sx?:\d+)/u;

/** Pure: the evidence a refused row carries, from the land command's output. */
export function ratchetRawEvidence(text: string, concurrent: number | null): RatchetRawEvidence {
  const lines = text.split(/\r?\n/u).map((l) => l.replace(/\s+$/u, '')).filter((l) => l.trim() !== '');
  // r1: every kept line goes through the shared secret redactor first (the ledger is widely read · src/debug/secret-redaction.ts),
  // then is clipped by code point (never splitting a surrogate pair) to LINE_CHARS including the ellipsis
  const clip = (l: string) => clipCodePoints(redactSecretText(l), LINE_CHARS);
  const assert = [...new Set(lines.filter((l) => l.startsWith('RATCHET_TEST '))
    .map((l) => l.slice('RATCHET_TEST '.length))
    .filter((l) => ASSERT_RX.test(l))
    .map(clip))].slice(0, ASSERT_LINES);
  const result = [...lines].reverse().find((l) => /^RATCHET_PREFLIGHT\b/u.test(l)) ?? '';
  const host = /\bhost=([A-Za-z0-9][A-Za-z0-9_.-]{0,62})/u.exec(result)?.[1] ?? null;
  const fallbackFrom = /\bfallbackFrom=([A-Za-z0-9][A-Za-z0-9_.-]{0,62})/u.exec(result)?.[1];
  return { assert, tail: lines.slice(-RAW_TAIL_LINES).map(clip), host, ...(fallbackFrom ? { fallbackFrom } : {}), concurrent };
}

/** Pure: lands in flight at `nowMs` other than `pr` — a PR whose last live `landing` row (inside `windowMs`) has no later
 *  landed / refused / landing-claim-released row. */
export function landsInFlight(byPr: ReadonlyMap<number, readonly LedgerRow[]>, pr: number, nowMs: number, windowMs: number): number {
  let n = 0;
  for (const [other, rows] of byPr) {
    if (other === pr) continue;
    let open = false;
    for (const r of rows) {
      if (r.mode !== 'live') continue;
      if (r.event === 'landing') open = nowMs - Date.parse(r.at) <= windowMs;
      else if (r.event === 'landed' || r.event === 'refused' || r.event === 'landing-claim-released') open = false;
    }
    if (open) n++;
  }
  return n;
}

/** A land is «in flight» for at most its land-run job's cap (graphs/policies/job-kinds.yaml land-run.timeout_min) · null = unreadable. */
export function landInFlightWindowMs(file = fileURLToPath(new URL('../../graphs/policies/job-kinds.yaml', import.meta.url))): number | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { parseJobKinds } = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
    const k = parseJobKinds(readFileSync(file, 'utf8')).kinds.get('land-run');
    return k ? k.timeoutMin * 60_000 : null;
  } catch { return null; }
}

/** Pure: `text` clipped to at most `max` code points, the ellipsis included (never splits a surrogate pair). */
export function clipCodePoints(text: string, max: number): string {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, Math.max(0, max - 1)).join('')}…` : text;
}
