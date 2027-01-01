// REPAIR-PLACEMENT-NEEDS-PR-READ (0.4.17 P0 · Claude OP 12-16 03:2x) — what one review-reject repair launch ended as.
//
// S: the repair owner (review-reject-owner.ts) launches one `eln fleet batch` per PR head into <launch.dir>/<batch>/ and its output goes
//    to <batch>/batch.log. Once a batch.log exists the head was «launched» and the owner never looked at it again.
// C: 12-16 00:17–00:29 KST twelve launches: six were refused on a spot host («repair target #N: the PR could not be read» — a spot host
//    has no GitHub access by design), four ended «repair: stranded <branch> <sha> — not on <PR branch> … (run: terminal gate-failed)»
//    on msb1 after up to 65 min · 14.9 GB. Every one of them held its head for good, and the refused ones counted as a repair round.
// Q: what did a launch end as — so a refused one waits and runs again, and a stranded fix commit is named and retried or handed on?
// A: the batch door's own JSON at the end of batch.log (plan ⊕ envelopes · one goal per repair batch) read into one attempt:
//    refused (nothing ran: placement wait · spawn refused · claim lost) · stranded (a fix commit that never reached the PR branch ⊕ its
//    host · branch · commit · failing gate) · done · failed · timeout · stopped · running (no final JSON yet).
// 세 얼굴: 관측 = the attempt kind ⊕ host ⊕ detail per launch dir / 판단 근거 = the batch door's envelope (state · summary) — never a
//          guess from the log's prose around it / 수복과 인계 = review-reject-owner decides (relaunch · retry · hand off) on it.
import { launchElsewhere } from '../worker/launch-door.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { failedLaunch } from './repair-launch-verification.js';

export type RepairAttemptKind = 'running' | 'dead-launch' | 'refused' | 'stranded' | 'done' | 'failed' | 'timeout' | 'stopped' | 'lease-lost';

export interface StrandedRepair { readonly host: string | null; readonly branch: string; readonly commit: string; readonly gate: string }

export interface RepairAttempt {
  /** #47545 r1 ①: when the launch ended (its batch.log's last write, ISO) · absent = unknown (the launch stamp is used). */
  readonly endedAt?: string;
  /** The request dir (`rro-<pr>-<head8>-<stamp>`). */
  readonly batch: string;
  /** When it was launched (the dir stamp, UTC) · null = no stamp. */
  readonly at: string | null;
  readonly kind: RepairAttemptKind;
  /** Where it ran (the envelope's host prefix, else the plan's placement) · null = nowhere. */
  readonly host: string | null;
  readonly detail: string;
  readonly roomRefused?: boolean;
  readonly stranded?: StrandedRepair;
  /** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ③: the hosts whose worker lease expired under this launch (the batch door's «<host> lease
   *  expired» notes) — a relaunch avoids them while another ledger host has room. */
  readonly lostHosts?: readonly string[];
  /** ④: the PR head a done launch pushed (its CHILD_RESULT `pr=<n> head=<12>`) · absent = none. */
  readonly newHead?: string;
}

/** E1: a refused launch (nothing ran) or a stranded one (its fix commit is named and retried / handed on) takes no repair round ·
 *  TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ②③: nor does a launch stopped by its wallclock (timeout) or whose worker lease was lost —
 *  neither produced a head, each is relaunched under its own cap. */
export const ROUND_FREE: ReadonlySet<RepairAttemptKind> = new Set(['refused', 'stranded', 'timeout', 'lease-lost']);

/** The request dir stamp (`…-YYYYMMDDHHMMSS`, written from the owner's clock in UTC) → ISO · null = none. */
export function stampOf(batch: string): string | null {
  const m = /-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/u.exec(batch);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

interface BatchDoc { readonly plan?: { readonly placement?: { readonly mode?: string; readonly host?: string; readonly reason?: string } }; readonly envelopes: readonly { readonly state?: unknown; readonly summary?: unknown; readonly repairHost?: unknown; readonly refusal?: unknown }[] }

/** The batch door's final JSON in a batch.log (`--json`: pretty-printed plan ⊕ envelopes · or one line `{"envelopes":[…]}` when every
 *  goal was refused at launch) — the last parseable top-level object with an `envelopes` list · null = none yet. */
export function batchLogDoc(text: string): BatchDoc | null {
  const lines = text.split('\n');
  const ends = lines.flatMap((l, i) => (l.trimEnd() === '}' || (l.startsWith('{') && l.trimEnd().endsWith('}')) ? [i] : []));
  for (let s = lines.length - 1; s >= 0; s--) {
    if (!lines[s]!.startsWith('{')) continue;
    for (let k = ends.length - 1; k >= 0 && ends[k]! >= s; k--) {
      try {
        const v = JSON.parse(lines.slice(s, ends[k]! + 1).join('\n')) as unknown;
        if (v && typeof v === 'object' && Array.isArray((v as BatchDoc).envelopes)) return v as BatchDoc;
      } catch { /* not this span */ }
    }
  }
  return null;
}

// capsule-repair-target.ts repairPushBack's stranded line ⊕ endAfterRepair's «(run: <end reason>)»
const STRANDED = /repair: stranded (\S+) ([0-9a-f]{7,40}) — not on (\S+)(?: · source=([A-Za-z0-9._-]+))?/u;
const GATE = /\(run: (?:terminal )?([^()·]+?)\s*[()]/u;
const HOST = /^([A-Za-z0-9._-]+): /u;
const LOST = /(?:^|· )([A-Za-z0-9._-]+) lease expired: /gu;
const LOST_END = /(?:no reachable census host remains|redispatch exhausted)\s*$/u;
const PUSHED = /CHILD_RESULT \S+ pr=\d+ head=([0-9a-f]{7,40})/u;

/** One launch, read from its batch.log text (pure). */
export function repairAttemptOf(batch: string, text: string): RepairAttempt {
  const at = stampOf(batch);
  const doc = batchLogDoc(text);
  const env = doc?.envelopes[0];
  if (!doc || !env) return { batch, at, kind: 'running', host: null, detail: 'no batch result yet' };
  const placement = doc.plan?.placement;
  const summary = typeof env.summary === 'string' ? env.summary : '';
  const host = typeof env.repairHost === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(env.repairHost)
    ? env.repairHost : HOST.exec(summary)?.[1] ?? (placement && placement.mode !== 'refused' && typeof placement.host === 'string' ? placement.host : null);
  const detail = summary.replace(/\s+/gu, ' ').slice(0, 300);
  const state = typeof env.state === 'string' ? env.state : '';
  // nothing ran: a placement wait / refusal · a refused spawn (e.g. a PR the host cannot read) · a lost claim · a dry «placed»
  if (state === 'refused' || state === 'placed' || state === 'planned') {
    const roomRefused = launchElsewhere(env.refusal) || summary.includes('waiting for room');
    return { batch, at, kind: 'refused', host, detail, ...(roomRefused ? { roomRefused } : {}) };
  }
  const s = STRANDED.exec(summary);
  if (s) return { batch, at, kind: 'stranded', host, detail, stranded: { host: s[4] ?? host, branch: s[1]!, commit: s[2]!, gate: GATE.exec(summary.slice(s.index))?.[1]?.trim() || 'unknown' } };
  // ③ the batch door's remote dispatch lost every worker it tried («<host> lease expired: … · no reachable census host remains»)
  const lostHosts = [...summary.matchAll(LOST)].map(m => m[1]!);
  if (lostHosts.length && state !== 'done' && state !== 'timeout' && LOST_END.test(summary.trim())) {
    return { batch, at, kind: 'lease-lost', host: lostHosts.at(-1)!, detail, lostHosts };
  }
  if (state === 'done') {
    const h = PUSHED.exec(summary)?.[1];
    return { batch, at, kind: 'done', host, detail, ...(h ? { newHead: h } : {}) };
  }
  if (state === 'timeout' || state === 'stopped') return { batch, at, kind: state, host, detail, ...(lostHosts.length ? { lostHosts } : {}) };
  return { batch, at, kind: 'failed', host, detail };
}

/** The launch in a request dir (`<root>/<batch>/batch.log`) · null = never launched. */
export function readRepairAttempt(root: string, batch: string): RepairAttempt | null {
  const log = join(root, batch, 'batch.log');
  const failure = failedLaunch(join(root, batch));
  if (!existsSync(log) && !failure) return null;
  let text = '';
  try { text = readFileSync(log, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { batch, at: stampOf(batch), kind: 'running', host: null, detail: 'batch log unreadable' };
  }
  if (failure && !text.trim()) return { batch, at: stampOf(batch), kind: 'refused', host: null, detail: failure };
  const a = repairAttemptOf(batch, text);
  // #47545 r1 ①: a finished launch's end = the batch door's last write to its log (a 60-min run that lost its lease ends 60 min after
  // its stamp — a relaunch wait counts from there, not from the launch)
  if (a.kind === 'running') return a;
  try { return { ...a, endedAt: statSync(log).mtime.toISOString() }; } catch { return a; }
}
