// LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2 (0.4.16 P0 · 12-15 07:43 KST) — a recorded queue removal the green intake honors.
//
// S: 12-15 07:43 an OP hand took #45922 @7309ed18 off hq-lane (review FAIL · core must 1). The removal lived only in a backup file
//    name (hq-lane.queue.bak-typefix-drop-074314); at 07:50:56 the green intake read a fresh msb1 GREEN receipt of the SAME head and
//    wrote «45922|p1 green-intake» back · the train landed it 07:57 (52f944cf416).
// C: the intake already keeps two removals out: a land hold (TRAIN-HONOR-LAND-HOLD · every head until unhold) and a stale eviction
//    (TRAIN-STALE-PR-EVICT · the evicted head). A plain «take this head off the lane, for this reason» had no record at all.
// A: one JSONL file next to the queue (`<queue>.drops.jsonl` · `{pr, head, by, why, at}` · the last row per PR stands) — written by
//    `eln land train drop` under the queue's own flock together with the line removal. The intake skips a GREEN receipt while the
//    PR's current head is the dropped head («dropped» · seen once per receipt); a new head is new information and boards again.
//    An operator who puts the line back by hand (queue-p0) is not overruled: only the intake's automatic re-add is.
// 세 얼굴: 관측 = `train.queue-drop` (train ledger) ⊕ `train.green-intake-skip` why «dropped» with the drop's by ⊕ why · 판단 근거 = the
//          drop file (PR ⊕ head) · 수복과 인계 = push a new head (eligible again) or put the line back by hand.
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { indexPregateReceiptDirs, pregateLaneDir, readPregateReceipt } from '../../kit/receipt/index.js';
import { seatStateRoot } from '../../loop-agent/bodies/run-lifecycle-shared.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { liveTrainRepo } from '../../kit/host-paths/live.js';
import { loadReceiptIdentityPolicy } from '../../kit/receipt-identity/index.js';
import { weakerTestsDiff } from '../review-hold.js';
import { evictedHeadOf } from './stale-evict.js';

export interface QueueDrop { readonly pr: number; readonly head: string; readonly by: string; readonly why: string; readonly at: string; readonly host?: string; readonly retryEligible?: boolean }

export { queueDropFile } from './queue-drop-path.js';
export { queueDropFile as queueDropFileFromFile } from './queue-drop-file.js';

const HEAD = /^[a-f0-9]{12,40}$/;

interface ReleaseCache {
  index?: { root: string; stamp: number | null; dirs: Map<number, string[]> };
  verdicts: Map<string, { released: boolean; count: number }>;
}
const newReleaseCache = (): ReleaseCache => ({ verdicts: new Map() });

/** JSONL text → pr → its last drop (a torn or malformed row is skipped). */
export function parseQueueDrops(text: string, opts: { seatState?: string; repo?: string } = {}, cache: ReleaseCache = newReleaseCache()): Map<number, QueueDrop> {
  const reds = new Map<number, QueueDrop[]>();
  const out = new Map<number, QueueDrop>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      if (typeof r.pr !== 'number' || !Number.isSafeInteger(r.pr) || typeof r.head !== 'string' || !HEAD.test(r.head.toLowerCase())) continue;
      const drop: QueueDrop = { pr: r.pr, head: r.head.toLowerCase(), by: String(r.by ?? ''), why: String(r.why ?? ''), at: String(r.at ?? ''),
        ...(typeof r.host === 'string' && /^[\w.-]+$/.test(r.host) ? { host: r.host } : {}), ...(r.retryEligible === true ? { retryEligible: true } : {}) };
      out.set(r.pr, drop);
      reds.set(drop.pr, [...(reds.get(drop.pr) ?? []), drop]);
    } catch { /* a torn line is skipped */ }
  }
  // One lane index per changed lane directory, shared by every PR and reused across reader calls.
  const state = opts.seatState ?? seatStateRoot();
  const root = pregateLaneDir('PREGATE-GREEN', state);
  let stamp: number | null;
  try { stamp = statSync(root).mtimeMs; } catch { stamp = null; }
  if (!cache.index || cache.index.root !== root || cache.index.stamp !== stamp) {
    try { cache.index = { root, stamp, dirs: indexPregateReceiptDirs(state, 'PREGATE-GREEN') }; }
    catch { delete cache.index; } // unknown is not evidence of release
  }
  // Expose retry eligibility only for the first drop on this head, including records written by older workers.
  for (const [pr, drop] of out) {
    const history = reds.get(pr) ?? [];
    const sameHead = (h: string) => h.startsWith(drop.head) || drop.head.startsWith(h);
    if (drop.retryEligible && history.filter(r => sameHead(r.head)).length !== 1) {
      const { retryEligible: _retry, ...held } = drop; out.set(pr, held);
    }
  }
  for (const [pr, drop] of out) {
    if (!drop.retryEligible && (!/^individual-red(?:\b|$)/i.test(drop.why) || !!drop.host)) continue;
    const same = (h: string) => h.startsWith(drop.head) || drop.head.startsWith(h);
    if ((reds.get(pr) ?? []).filter(r => same(r.head)).length !== 1) continue;
    const at = Date.parse(drop.at);
    if (!Number.isFinite(at)) continue;
    const key = JSON.stringify([root, opts.repo ?? '', pr, drop.head, drop.at]);
    const verdict = cache.verdicts.get(key);
    if (verdict?.released) { out.delete(pr); continue; }
    if (!cache.index) continue;
    const dirs = cache.index.dirs.get(pr);
    const count = dirs?.length ?? 0;
    if (verdict && count <= verdict.count) { verdict.count = count; continue; }
    let released = false;
    for (const dir of dirs ?? []) {
      try {
        if (!basename(dir).startsWith(`${pr}-${drop.head.slice(0, 12)}-`)) continue;
        const receipt = readPregateReceipt(dir, { expectedPr: pr });
        if (!receipt || !same(receipt.head.toLowerCase()) || !basename(dir).startsWith(`${pr}-${receipt.head.slice(0, 12)}-`) ||
            !['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'].includes(receipt.status ?? '') ||
            receipt.mtimeMs === undefined || receipt.mtimeMs <= at || (drop.retryEligible && (!drop.host || receipt.host === drop.host || !receipt.host || receipt.retryOfHost !== drop.host))) continue;
        const raw = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
        if (raw.failure || (Array.isArray(raw.steps) && raw.steps.some((step: { exit?: unknown }) => step.exit !== 0)) ||
            raw.weakened === true || raw.fewerTests === true || raw.lessTests === true ||
            raw.weakenedTests === true || raw.testWeakening === true) continue;
        if (weakerTestsDiff(gitAt(opts.repo ?? liveTrainRepo()), receipt.head, loadReceiptIdentityPolicy().mainRef)) continue;
        released = true;
        out.delete(pr);
        break;
      } catch { /* one broken receipt must not hide another */ }
    }
    cache.verdicts.set(key, { released, count });
  }
  return out;
}

/** The intake's `dropped` port: cache ledger bytes by size ⊕ mtime, but recheck receipts each read · no file = no drops. A read error
 *  throws (the intake records `train.green-intake-drops-unreadable` and reads no drops this sweep — the old behaviour). */
export function queueDropReader(file: string, opts: { seatState?: string; repo?: string; stateRoot?: string; raw?: boolean } = {}): () => ReadonlyMap<number, QueueDrop> {
  let cache: { key: string; text: string } | null = null;
  const releases = newReleaseCache();
  return () => {
    let key: string;
    try { const st = statSync(file); key = `${st.size}:${st.mtimeMs}`; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new Map(); throw e; }
    if (cache?.key !== key) cache = { key, text: readFileSync(file, 'utf8') };
    const drops = parseQueueDrops(cache.text, opts, releases);
    if (opts.raw || ![...drops.values()].some(d => d.why.startsWith('proof only:'))) return drops;
    try {
      const live = require('./live.js') as typeof import('./live.js');
      const defaults = live.livePaths();
      const paths = { ...defaults, ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}), ...(opts.repo ? { repo: opts.repo } : {}) };
      const { proofOnly: config, systemLands } = live.trainPolicyReader(paths.stateRoot)(), open = config?.on ? live.sharedOpenList(paths) : null;
      const byPr = new Map(open?.prs.map(p => [p.number, p]));
      const aside = [...drops].filter(([, d]) => d.why.startsWith('proof only:')), rows = aside.flatMap(([pr, d]) => {
        const record = byPr.get(pr), head = record?.headRefOid;
        return record && typeof head === 'string' && (!record.state || record.state === 'OPEN') && (head.startsWith(d.head) || d.head.startsWith(head)) ? [{ pr, record }] : [];
      });
      const stands = config?.on ? (require('./proof-facts.js') as typeof import('./proof-facts.js')).proofStands(paths.stateRoot, rows, { ...config, kinds: systemLands?.kinds ?? [] }) : new Set<number>();
      for (const [pr] of aside) if (!stands.has(pr)) drops.delete(pr);
    } catch { for (const [pr, d] of drops) if (d.why.startsWith('proof only:')) drops.delete(pr); }
    return drops;
  };
}

/** Is `head` (the PR's current head) the head its last drop names? (prefix either way: a 12-char queue token or a full sha) */
export function droppedHeadOf(drops: ReadonlyMap<number, { head: string }>, pr: number, head: string): boolean {
  return evictedHeadOf(drops, pr, head.toLowerCase());
}

/** The `head=` token of a queue line's note (the intake writes 12 hex chars · an operator may write a longer sha) · absent = none. */
function lineHead(line: string): string | undefined {
  return line.slice(line.indexOf('|') + 1).match(/(?:^|\s)head(?:=|\s+)([a-f0-9]{12,40})\b/i)?.[1]?.toLowerCase();
}

/**
 * Take the PR's line for THIS head off the queue and record the drop — one critical section under the queue's writer locks
 * (`transact`), so a green-intake sweep (which writes under the same locks) sees either both or neither. A line whose `head=` names
 * another head (a newer head queued meanwhile) is kept · a line with no head token is the PR's only line and leaves. Returns the
 * removed and the kept lines · null = the queue lock was busy (nothing written). A PR with no line is still recorded (an earlier
 * hand removal can be recorded after the fact).
 */
export function dropQueueLine(queue: { transact(update: (before: string) => string | undefined): boolean }, dropFile: string,
  d: { pr: number; head: string; by: string; why: string; current?: boolean; host?: string; retryEligible?: boolean }, now: () => Date = () => new Date()): { removed: string[]; kept: string[]; drop: QueueDrop } | null {
  const head = d.head.toLowerCase();
  if (!Number.isSafeInteger(d.pr) || d.pr <= 0) throw new Error('queue drop: PR number required');
  if (!HEAD.test(head)) throw new Error('queue drop: --head must be 12–40 hex characters');
  if (!d.why.trim()) throw new Error('queue drop: --reason required');
  if (!d.by.trim()) throw new Error('queue drop: --by required');
  let drop: QueueDrop = { pr: d.pr, head, by: d.by.trim().toUpperCase(), why: d.why.trim().slice(0, 300), at: now().toISOString(),
    ...(d.host && /^[\w.-]+$/.test(d.host) ? { host: d.host } : {}), ...(d.retryEligible && d.host ? { retryEligible: true } : {}) };
  let removed: string[] = []; let kept: string[] = [];
  const ok = queue.transact(before => {
    const lines = before.split('\n');
    const mine = lines.filter(l => Number(l.split('|', 1)[0]) === d.pr);
    // TRAIN-REPAIR-DROP-STALE-LINE: `current` = the caller read `head` as the PR's head NOW (the repair handoff), so a line naming
    // another head is an OLDER one that resolves to this head anyway — keeping it re-dropped #49253 42× in 30 min (12-21 · removed [])
    const sameHead = (l: string) => { const t = lineHead(l); return d.current || !t || t.startsWith(head) || head.startsWith(t); };
    removed = mine.filter(sameHead); kept = mine.filter(l => !sameHead(l));
    mkdirSync(dirname(dropFile), { recursive: true });
    // One retry per PR head, even if a process restarts or another drop reason is recorded.
    if (drop.retryEligible) {
      let previous = '';
      try { previous = readFileSync(dropFile, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const repeated = previous.split('\n').some(line => {
        try { const r = JSON.parse(line); return r.pr === d.pr && typeof r.head === 'string' && (r.head.startsWith(head) || head.startsWith(r.head)); }
        catch { return false; }
      });
      if (repeated) { const { retryEligible: _retry, ...held } = drop; drop = held; }
    }
    appendFileSync(dropFile, `${JSON.stringify(drop)}\n`);
    if (!removed.length) return undefined;
    const gone = new Set(removed);
    return lines.filter(l => !gone.has(l)).join('\n');
  });
  return ok ? { removed, kept, drop } : null;
}
