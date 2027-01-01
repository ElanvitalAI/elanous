// LAND-RECEIPT-REHOME (대표 12-03 14:0x «사무실 호스트 공백이 이틀 정도 예상됩니다 · 로직 고쳐 주세요»).
//
// S: the office hosts (msb1 · minim5 · mshq) went offline for ~2 days. ~26 open PRs had their only same-head pregate receipts on
//    those hosts; pregate keeps focused.raw in the host's temp dir, so the land graph read «wait focused-unreadable · focused raw
//    unreadable» every tick, forever. RECEIPT-PREFER-READABLE (#42175) picks a readable receipt — none existed. An agent re-gated
//    them by hand on online hosts.
// C: the guardian ledger (resource facts) already says those hosts are unhealthy / reserved; the GATE-DESK already runs a light
//    pregate on an available host (kind pregate-light · dedupe pr ⊕ head · it writes focused.raw next to receipt.json) — nobody
//    joined the two.
// Q: how does a stranded receipt get a readable twin without a person, without a new runner, without asking the dead host?
// A: when the decision is focused-unreadable and EVERY same-head receipt sits on a host the ledger rules out (unhealthy · reserved ·
//    not in hosts.pregate) with no local raw, the tick submits ONE pregate-light job for that head (by land-graph-rehome) — the
//    desk picks the host from the guardian's room. New submissions per tick are capped by train-manager agent.yaml
//    `receipt_rehome_per_tick_max`; the desk's launchKey (pr ⊕ head) makes a second tick reuse the same job. Reading a raw never
//    ssh's a host the ledger rules out (reason `host-unavailable`).
//
// RECEIPT-SOURCE-REGATE (12-06): a head the security check refuses (receipt-security-repair · e.g. a pre-#42911 desk receipt whose
//   SUMMARY names no source digest) gets ONE more re-gate of its own — identity `<pr>:<head>:security`, desk param regate=security,
//   which re-runs the head's spent (done) job once. After it (done or failed) the head is re-gated by no path again; the new
//   receipt is the newest same-head dir and carries its digest. Rows: src/land-graph/receipt-security-seen.ts (one per head per window).
//
// 세 얼굴: 관측 = last-tick.json `rehome` (requested · in-flight · capped · done) ⊕ the decision why ⊕ `eln job status --by
//   land-graph-rehome` / 판단 근거 = the guardian ledger (`eln world facts get host.<h>` · hosts.pregate) / 수복과 인계 = the desk
//   job's own receipt (a GREEN dir with focused.raw) is read by the next tick; a failed job is the desk's retry (max_attempts) —
//   after that the decision stays focused-unreadable and its RES card names the hosts.
import { ReviewRefusal } from './train/review-split.js';
import type { HostFact } from '../kit/resource-facts/types.js';

export const HOST_UNAVAILABLE = 'host-unavailable';
export const REHOME_BY = 'land-graph-rehome';
export const REHOME_KIND = 'pregate-light';

/** Pure: why the guardian ledger rules this host out (unhealthy · reserved · declared off → unhealthy · registry state retired/removed)
 *  · null = not ruled out. A host the ledger does not know is not ruled out by default (a receipt may name a seat host or an alias
 *  the registry never listed — receipt source checks read it). LAND-REFUSAL-PATTERN (대표 12-06 09:3x «꺼진 gcp3 를 계속 찾음 — 머신
 *  원장을 보고 결정해야»): `unknown: 'rule-out'` = a place to RUN work (a train shard host) must be in the ledger. */
export function hostUnavailable(host: string, hosts: ReadonlyArray<Pick<HostFact, 'host' | 'health' | 'note'> & { readonly state?: string }>, o: { unknown?: 'allow' | 'rule-out' } = {}): string | null {
  const f = hosts.find(h => h.host.toLowerCase() === host.toLowerCase());
  if (!f) return o.unknown === 'rule-out' ? `${HOST_UNAVAILABLE} ${host} (not in ledger)` : null;
  if (f.state && f.state !== 'active') return `${HOST_UNAVAILABLE} ${f.host} (registry ${f.state})`;
  if (f.health !== 'unhealthy' && f.health !== 'reserved') return null;
  return `${HOST_UNAVAILABLE} ${f.host} (${f.health}${f.note ? ` · ${f.note.slice(0, 60)}` : ''})`;
}

export interface StrandedInput {
  /** Every same-head receipt of the PR (GREEN · RED), with whether a SHA-checked local raw copy exists. */
  readonly receipts: ReadonlyArray<{ readonly host: string; readonly localRaw: boolean }>;
  /** hosts.pregate from the guardian ledger (role gate ⊕ healthy ⊕ not HQ ⊕ paid approved). */
  readonly pregateHosts: readonly string[];
  unavailable(host: string): string | null;
}
export type Stranded = { readonly stranded: boolean; readonly why: string };

/** Pure: are this head's receipts all stranded on hosts the ledger rules out, with an available pregate host to re-gate on? */
export function strandedReceipts(i: StrandedInput): Stranded {
  if (!i.receipts.length) return { stranded: false, why: 'no same-head receipt' };
  if (i.receipts.some(r => r.localRaw)) return { stranded: false, why: 'a local raw exists' };
  const gate = new Set(i.pregateHosts.map(h => h.toLowerCase()));
  const live = i.receipts.find(r => !i.unavailable(r.host) && gate.has(r.host.toLowerCase()));
  if (live) return { stranded: false, why: `receipt host ${live.host} is available` };
  if (!i.pregateHosts.length) return { stranded: false, why: 'no available pregate host in the ledger' };
  const hosts = [...new Set(i.receipts.map(r => r.host))];
  return { stranded: true, why: hosts.map(h => i.unavailable(h) ?? `${HOST_UNAVAILABLE} ${h} (not in hosts.pregate)`).join(' · ') };
}

export interface RehomeJob { readonly key: string; readonly pr: number; readonly head: string; readonly status: string; readonly rc: number | null; readonly host?: string; readonly why?: string }
/** The land tick's port (live: src/land-graph/land-desk.ts rehomeDesk over the GATE-DESK file ledger). */
export interface ReceiptRehome {
  /** New ordinary re-gate jobs per tick; moved-head supply bypasses this submission cap. The desk still limits execution. */
  readonly perTickMax: number;
  stranded(pr: number, head: string): Stranded;
  /** The desk job for (pr, head) that is not terminal · null = none. */
  open(pr: number, head: string): RehomeJob | null;
  /** Submit (idempotent by the desk launchKey pr ⊕ head). `security` = the one security re-gate of this head (RECEIPT-SOURCE-REGATE). */
  submit(pr: number, head: string, why: string, o?: { readonly security?: boolean; readonly supply?: boolean; readonly train?: boolean; readonly ratchet?: boolean }): { key: string; reused: boolean; terminal: boolean; status: string; skip?: string };
  /** This requester's terminal jobs not yet collected (collecting lets the desk gc them after keep_done_min). */
  collect(): RehomeJob[];
}
/** spent = the desk kept a terminal job for this head (done · or failed past max_attempts) and will not run it again. */
export type RehomeAction = 'requested' | 'in-flight' | 'capped' | 'spent' | 'skipped' | 'not-stranded' | 'error';
export interface RehomeOutcome { readonly reviewCore?: string[]; readonly pr: number; readonly head: string; readonly action: RehomeAction; readonly why: string; readonly key?: string }

/** One head: reuse an open job; security repair explicitly needs a new receipt even if its host is available.
 *  LAND-30-RECEIPT-SUPPLY (대표 12-09 20:3x «왜 착지 30 을 못 가나»): `supplyWhy` = a ready (non-draft · base main) head with NO
 *  same-head receipt at all — 12-09 20:2x 173 of 381 open non-draft PRs had never been pregated (hand PRs opened ready without a
 *  pregate; the triage pregates drafts only) while the desk pregate lane ran 2 of 4 slots. The same one-job-per-head identity
 *  (spent after it) applies, so a RED or failed run is never re-submitted here. */
export function rehomeOne(r: ReceiptRehome, pr: number, head: string, requestedThisTick: number, securityRepairWhy?: string, supplyWhy?: string, train = false, ratchet = false, movedHead = false): RehomeOutcome {
  try {
    const open = r.open(pr, head);
    if (open) return { pr, head, action: 'in-flight', why: `re-gate ${open.key} ${open.status}${open.host ? ` on ${open.host}` : ''}`, key: open.key };
    const s = securityRepairWhy !== undefined ? { stranded: true, why: securityRepairWhy }
      : supplyWhy !== undefined ? { stranded: true, why: supplyWhy } : r.stranded(pr, head);
    if (!s.stranded) return { pr, head, action: 'not-stranded', why: s.why };
    // A newly observed head must enter the desk on this look; the desk still controls execution and deduplicates by PR/head.
    if (!movedHead && requestedThisTick >= r.perTickMax) return { pr, head, action: 'capped', why: `${s.why} · re-gate cap ${r.perTickMax}/tick reached · next tick` };
    const reason = ratchet ? { ratchet: true } : securityRepairWhy !== undefined ? { security: true } : supplyWhy !== undefined ? { supply: true } : undefined;
    const sub = r.submit(pr, head, s.why, train ? { ...reason, train } : reason);
    if (sub.skip) return { pr, head, action: 'skipped', why: sub.skip, key: sub.key };
    if (sub.reused && sub.terminal) return { pr, head, action: 'spent', why: `${s.why} · re-gate ${sub.key} already ${sub.status} (desk retries spent)`, key: sub.key };
    return { pr, head, action: sub.reused ? 'in-flight' : 'requested', why: `${s.why} · re-gate ${sub.key}${sub.reused ? ' (reused)' : ''}`, key: sub.key };
  } catch (e) {
    return { pr, head, action: 'error', ...(e instanceof ReviewRefusal ? { reviewCore: e.core } : {}), why: `re-gate failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` };
  }
}


/** Compare against current PR facts before entering the synchronous desk submission. */
export async function rehomeCurrent(
  r: ReceiptRehome, pr: number, head: string, requestedThisTick: number, currentHead: () => Promise<string | null>,
  securityRepairWhy?: string, supplyWhy?: string, train = false, ratchet = false, movedHead = false,
): Promise<RehomeOutcome> {
  let current: string | null;
  try { current = await currentHead(); }
  catch (e) { return { pr, head, action: 'skipped', why: `rehome-skip: ${String(e instanceof Error ? e.message : e).slice(0, 200)}` }; }
  if (!current) return { pr, head, action: 'skipped', why: 'rehome-skip:head-unavailable' };
  if (current !== head) return { pr, head, action: 'skipped', why: 'rehome-skip:stale-head' };
  return rehomeOne(r, pr, head, requestedThisTick, securityRepairWhy, supplyWhy, train, ratchet, movedHead);
}
