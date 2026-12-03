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
// 세 얼굴: 관측 = last-tick.json `rehome` (requested · in-flight · capped · done) ⊕ the decision why ⊕ `eln job status --by
//   land-graph-rehome` / 판단 근거 = the guardian ledger (`eln world facts get host.<h>` · hosts.pregate) / 수복과 인계 = the desk
//   job's own receipt (a GREEN dir with focused.raw) is read by the next tick; a failed job is the desk's retry (max_attempts) —
//   after that the decision stays focused-unreadable and its RES card names the hosts.
import type { HostFact } from '../kit/resource-facts/types.js';

export const HOST_UNAVAILABLE = 'host-unavailable';
export const REHOME_BY = 'land-graph-rehome';
export const REHOME_KIND = 'pregate-light';

/** Pure: why the guardian ledger rules this host out (unhealthy · reserved · declared off → unhealthy) · null = not ruled out.
 *  A host the ledger does not know is not ruled out (a receipt may name a seat host the registry never listed). */
export function hostUnavailable(host: string, hosts: ReadonlyArray<Pick<HostFact, 'host' | 'health' | 'note'>>): string | null {
  const f = hosts.find(h => h.host.toLowerCase() === host.toLowerCase());
  if (!f || (f.health !== 'unhealthy' && f.health !== 'reserved')) return null;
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
  /** train-manager agent.yaml receipt_rehome_per_tick_max — new desk jobs per tick (reuse of an open job does not count). */
  readonly perTickMax: number;
  stranded(pr: number, head: string): Stranded;
  /** The desk job for (pr, head) that is not terminal · null = none. */
  open(pr: number, head: string): RehomeJob | null;
  /** Submit (idempotent by the desk launchKey pr ⊕ head). */
  submit(pr: number, head: string, why: string): { key: string; reused: boolean; terminal: boolean; status: string };
  /** This requester's terminal jobs not yet collected (collecting lets the desk gc them after keep_done_min). */
  collect(): RehomeJob[];
}
/** spent = the desk kept a terminal job for this head (done · or failed past max_attempts) and will not run it again. */
export type RehomeAction = 'requested' | 'in-flight' | 'capped' | 'spent' | 'not-stranded' | 'error';
export interface RehomeOutcome { readonly pr: number; readonly head: string; readonly action: RehomeAction; readonly why: string; readonly key?: string }

/** One focused-unreadable head: in-flight job → wait on it · stranded → submit (under the per-tick cap) · else nothing. */
export function rehomeOne(r: ReceiptRehome, pr: number, head: string, requestedThisTick: number): RehomeOutcome {
  try {
    const open = r.open(pr, head);
    if (open) return { pr, head, action: 'in-flight', why: `re-gate ${open.key} ${open.status}${open.host ? ` on ${open.host}` : ''}`, key: open.key };
    const s = r.stranded(pr, head);
    if (!s.stranded) return { pr, head, action: 'not-stranded', why: s.why };
    if (requestedThisTick >= r.perTickMax) return { pr, head, action: 'capped', why: `${s.why} · re-gate cap ${r.perTickMax}/tick reached · next tick` };
    const sub = r.submit(pr, head, s.why);
    if (sub.reused && sub.terminal) return { pr, head, action: 'spent', why: `${s.why} · re-gate ${sub.key} already ${sub.status} (desk retries spent)`, key: sub.key };
    return { pr, head, action: sub.reused ? 'in-flight' : 'requested', why: `${s.why} · re-gate ${sub.key}${sub.reused ? ' (reused)' : ''}`, key: sub.key };
  } catch (e) {
    return { pr, head, action: 'error', why: `re-gate failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` };
  }
}
