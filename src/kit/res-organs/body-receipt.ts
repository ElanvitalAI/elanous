// kit/res-organs/body-receipt — LAUNCH-ON-LIVE-SUPPLY (P0 · 주인 수호자 · 대표 12-09 «발사 전에 두뇌·몸을 책임지고 공급하는 역할 · 살아 있는 공급을
// 받고 출발»). The BODY half (the brain half = CAPSULE-CHILD-BRAIN-LEASE): a launch door asks the guardian for a body receipt before it
// starts anything on a host; no receipt = no launch.
//
// S: 12-09 fleet batches launched onto spots that were tailnet-offline (9ae6168c · c6d75b08), onto aws2 after its own lease graph had
//    stopped it, and onto spots that ran codex on the exhausted default account's credit path — each launch found out on the host.
// C: the doors checked nothing live — the registry said «ready» and that was enough.
// Q: what must hold before a body is handed to a launch, and where is it written?
// A: one receipt per (host, purpose): the host is active · in a lane health · reached by the guardian's own probe within
//    host_seen_stale_min · its newest RES lease is not stopped/failed after that probe · not over load · a spot passed full onboarding
//    (hq seen · gh · leased codex on the subscription path) · the repo has room for one more checkout (worktrees < count_max).
//    The answer (receipt or refusal = 수호자 항원) is one line in the supply ledger {stateRoot}/supply/ledger.jsonl. Pure judge here ·
//    the CLI `eln loop guardian body-receipt` and verifyBodyReceipt (for doors) are the live side.
//
// 세 얼굴: 관측 = the supply ledger line (receipt id · facts · or refusal why) / 판단 근거 = guardian-world-rows.yaml thresholds ⊕
//   body_receipt: / 수복과 인계 = a refusal names the failed fact — the world rows already offer its door (quarantine · onboard ·
//   worktree-reclaim) · the launch picks another host or waits.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HostView, WorldRowsPolicy } from './world-rows.js';

export interface BodyReceiptPolicy { readonly ttlMin: number; readonly loadPerCpuMax: number }
export interface BodyReceipt { readonly id: string; readonly kind: 'body-receipt'; readonly host: string; readonly purpose: string; readonly at: string; readonly expiresAt: string; readonly facts: Readonly<Record<string, unknown>> }
export interface BodyRefusal { readonly kind: 'antigen'; readonly host: string; readonly purpose: string; readonly at: string; readonly failed: readonly string[] }

/** Pure: may this host be handed to a launch of `purpose` now? Every failed fact is named (an unknown fact fails). */
export function judgeBody(i: { host: HostView | null; worktrees: { total: number } | null; purpose: string; nowMs: number }, p: WorldRowsPolicy, r: BodyReceiptPolicy): BodyReceipt | BodyRefusal {
  const at = new Date(i.nowMs).toISOString(); const h = i.host; const failed: string[] = [];
  const name = h?.host ?? '?';
  if (!h) failed.push('registry: host not in the active registry');
  else {
    if (h.state !== 'active') failed.push(`state ${h.state}`);
    if (!p.laneHealth.includes(h.health)) failed.push(`health ${h.health}`);
    if (h.liveHealth && p.brokenHealth.includes(h.liveHealth)) failed.push(`live ${h.liveHealth}`);
    const seenMs = Date.parse(h.lastSeenAt ?? '');
    if (!Number.isFinite(seenMs)) failed.push('liveness: no guardian probe ever reached it');
    else if (i.nowMs - seenMs > p.hostSeenStaleMin * 60_000) failed.push(`liveness: last reached ${Math.round((i.nowMs - seenMs) / 60_000)} min ago`);
    if ((h.leaseState === 'stopped' || h.leaseState === 'failed') && !(Number.isFinite(seenMs) && h.leaseAt && seenMs > Date.parse(h.leaseAt) + 60_000)) failed.push(`lease ${h.leaseState}`);
    if (h.load1 !== null && h.ncpu && h.load1 / h.ncpu > r.loadPerCpuMax) failed.push(`load/ncpu ${(h.load1 / h.ncpu).toFixed(2)} > ${r.loadPerCpuMax}`);
    if (h.spot && !h.onboard?.ok) failed.push(`spot onboarding ${h.onboard ? `failed ${h.onboard.failed.join('·')}` : 'never verified'}`);
  }
  if (!i.worktrees) failed.push('worktree slots unknown');
  else if (i.worktrees.total >= p.worktrees.countMax) failed.push(`worktree slots full ${i.worktrees.total}/${p.worktrees.countMax}`);
  if (failed.length) return { kind: 'antigen', host: name, purpose: i.purpose, at, failed };
  const id = `body-${createHash('sha256').update(`${name}\u0000${i.purpose}\u0000${at}`).digest('hex').slice(0, 12)}`;
  return { id, kind: 'body-receipt', host: name, purpose: i.purpose, at, expiresAt: new Date(i.nowMs + r.ttlMin * 60_000).toISOString(),
    facts: { seen: h!.lastSeenAt, lease: h!.leaseState, health: h!.health, spot: h!.spot, worktrees: i.worktrees!.total } };
}

export const supplyLedgerPath = (stateRoot: string): string => join(stateRoot, 'supply', 'ledger.jsonl');
export function appendSupply(stateRoot: string, row: BodyReceipt | BodyRefusal): void {
  mkdirSync(dirname(supplyLedgerPath(stateRoot)), { recursive: true });
  appendFileSync(supplyLedgerPath(stateRoot), `${JSON.stringify({ ...row, by: 'GUARDIAN', side: 'body' })}\n`);
}
/** A launch door's check: the receipt exists in the supply ledger, names this host, and has not expired. */
export function verifyBodyReceipt(stateRoot: string, id: string, host: string, nowMs: number): { ok: true } | { ok: false; why: string } {
  if (!existsSync(supplyLedgerPath(stateRoot))) return { ok: false, why: 'no supply ledger' };
  const lines = readFileSync(supplyLedgerPath(stateRoot), 'utf8').trim().split('\n').reverse();
  for (const l of lines) {
    let j: Partial<BodyReceipt>; try { j = JSON.parse(l) as Partial<BodyReceipt>; } catch { continue; }
    if (j.kind !== 'body-receipt' || j.id !== id) continue;
    if (j.host !== host) return { ok: false, why: `receipt ${id} is for ${j.host}` };
    return Date.parse(j.expiresAt ?? '') > nowMs ? { ok: true } : { ok: false, why: `receipt ${id} expired ${j.expiresAt}` };
  }
  return { ok: false, why: `receipt ${id} not found` };
}
