// kit/elan-organ/rx-levers-live — the lever bodies the sub-coordinators wire into the TC-RX-SUB-READER hook (rx-sub-hook.ts) and the
// live hook call the shared tick door makes (src/loop-agent/cli.ts · fail-open: a hook failure never stops the sub's own tick).
// A lever is the sub's OWN existing door, pulled once for one TC row — never a second judge. Not every lever in rx-levers.yaml is wired
// yet: an unwired lever is handed up (COS → OP) with its reason by the hook (slice 1 wires the butler's).
//
// judge-evidence-rerequest (JUDGE-BUTLER · judge-queue-jam · the stage door «judge-butler re-request · receipt supply»): the butler's
// own last queue (last-tick.json `queue` · kit/judge-queue rows) names the cells waiting on EVIDENCE (lane evidence: missing ·
// sign-refused — the owner must produce a receipt, the butler cannot sign them). The lever re-requests that supply in one mail to the
// supply member (DSP · the hands' assigner), oldest first. A queue with no evidence-lane cell = nothing to re-request (the jam is the
// butler's own signing or a human judge) → the lever fails and the hook hands the row up with that reason.
import { loopDirectoryId, organId } from '../../loop-agent/organ-id.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUTLER_SEAT } from '../../judge-butler/memory.js';
import type { QueueRow } from '../judge-queue/index.js';
import type { Lever, SubRxResult } from './rx-sub-hook.js';
import type { SelfBreachResult } from './self-breach-act.js';
import type { CoverTickResult } from './super-cover.js';

const liveSelfBreachTickLazy = (stateRoot: string, agentId: string, now: Date, makeLevers?: typeof import('./self-breach-act.js').liveSelfLevers): { result: SelfBreachResult | null; why: string | null } =>
  (require('./self-breach-act.js') as typeof import('./self-breach-act.js')).liveSelfBreachTick(stateRoot, agentId, now, makeLevers);

const liveSuperCoverLazy = (stateRoot: string, agentId: string, now: Date): { results: CoverTickResult[]; why: string | null } =>
  (require('./super-cover.js') as typeof import('./super-cover.js')).liveSuperCoverTick(stateRoot, agentId, now);
export type DoorSummary = { rxLevers?: SubRxResult | { error: string }; selfBreach?: SelfBreachResult | { error: string }; superCover?: { results: CoverTickResult[]; why: string | null } };

const LIST_MAX = 20; // not-policy: one mail lists at most this many cells (the rest ride the next pull)

/** Pure: the evidence-lane cells of the butler's last queue, oldest first. */
export function evidenceCells(queue: readonly Partial<QueueRow>[]): Array<{ cell: string; reason: string; why: string; since: string }> {
  return queue.filter(r => r.lane === 'evidence' && typeof r.cell === 'string')
    .map(r => ({ cell: r.cell!, reason: String(r.reason ?? ''), why: String(r.why ?? ''), since: String(r.since ?? '') }))
    .sort((a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0) || a.cell.localeCompare(b.cell));
}

/** r1 should-2 (no address literals): the organ's supply member (organ spec `members` role supply → its loop agent's liaison
 *  address) · null = undeclared (the lever fails with the reason and the hook hands the row up). */
export function supplyAddressOf(organ: string): string | null {
  const { loadOrgans } = require('./spec.js') as typeof import('./spec.js');
  const { readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const agent = loadOrgans().find(o => o.spec?.id === organ)?.spec?.members.find(m => m.role === 'supply')?.agent;
  return agent ? readLoopAgentFacts().find(a => a.id === agent)?.address?.toUpperCase() ?? null : null;
}

/** The butler's re-request lever over its home (last-tick.json) and a mail post (once per key). `to` = the receipt supplier's
 *  address (default: the row's organ supply member · liaison). */
export function judgeEvidenceRerequestLever(home: string, post: (key: string, to: string, body: string) => void, to?: string): Lever {
  return (rx, now) => {
    const supplier = to ?? supplyAddressOf(rx.organ);
    if (!supplier) return { ok: false, why: `no supply member declared for organ ${rx.organ} — nobody to re-request receipts from` };
    let queue: Partial<QueueRow>[];
    try { const t = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { queue?: unknown }; queue = Array.isArray(t.queue) ? t.queue as Partial<QueueRow>[] : []; }
    catch { return { ok: false, why: 'butler last-tick unreadable — no queue to read' }; }
    const cells = evidenceCells(queue);
    if (!cells.length) return { ok: false, why: `no evidence-lane cell in the butler queue (${queue.length} rows) — the jam is signing or a human judge, not receipt supply` };
    const list = cells.slice(0, LIST_MAX).map(c => `${c.cell} (${c.reason}${c.since ? ` · since ${c.since.slice(0, 16)}` : ''})`);
    post(`rx-lever:${rx.id}`, supplier, `[${BUTLER_SEAT} · 증거 재요청 · TC 처방 ${rx.id}] 판정 대기가 증거 부족으로 막혔다 — 영수(같은 head pregate · 장면 요약 · E4) 공급이 필요한 칸 ${cells.length}개(오래된 순): ${list.join(' · ')}${cells.length > LIST_MAX ? ` · 외 ${cells.length - LIST_MAX}` : ''} · 검증 ${rx.verify} · ${now.toISOString()}`);
    return { ok: true, why: `${cells.length} evidence cell(s) re-requested from ${supplier} (${cells.slice(0, 3).map(c => c.cell).join(', ')}${cells.length > 3 ? ' …' : ''})` };
  };
}

/** The levers a sub's body wires, by its address (absent = none wired · the hook hands its rows up with the reason). */
export function liveLevers(address: string, stateRoot: string, post?: (key: string, to: string, body: string) => void,
  reviewFacts?: Parameters<typeof import('./rx-levers-bodies.js').liveReviewSwapPorts>[1]): Record<string, Lever> {
  // TC-RX-LEVERS (slice 2): each sub's own door (rx-levers-bodies.ts) — the address comes from the loop-agent facts (liaison)
  const b = require('./rx-levers-bodies.js') as typeof import('./rx-levers-bodies.js');
  const { readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const idOf = (a: string) => readLoopAgentFacts().find(x => x.address?.toUpperCase() === a.toUpperCase())?.id ?? null;
  address = organId(address);
  const me = idOf(address);
  if (me === 'train-manager') return { 'land-repair-lane': b.landRepairLaneLever(b.liveLandRepairPorts(stateRoot)) };
  if (me === 'run-doctor') return { relaunch: b.relaunchLever(b.liveRelaunchPorts(stateRoot)), 'hand-tab-restart': b.handTabRestartLever({ graph: 'hand-tab-health', fire: b.liveRelaunchPorts(stateRoot).fire }) };
  // ORG-SUPPLY-UNDER-TC (지시 12-18): the supply organs' levers
  if (me === 'brd') return { 'brd-ready-refill': b.brdReadyRefillLever(b.liveBrdRefillPorts(stateRoot)) };
  if (me === 'dsp') return { 'dsp-reassign': b.dspReassignLever(b.liveDspReassignPorts(stateRoot)) };
  if (me === 'fleet-lead') return { 'fleet-impl-reassign': b.fleetImplReassignLever(b.liveDspReassignPorts(stateRoot)) };
  if (me === 'gate-desk') return { 'gate-room-request': b.gateRoomRequestLever(b.liveGateRoomPorts(stateRoot)), 'closed-hosts-recheck': b.hostsRecheckLever(b.liveRelaunchPorts(stateRoot)) };
  if (address !== organId(BUTLER_SEAT)) return {};
  const { butlerHome } = require('../../judge-butler/memory.js') as typeof import('../../judge-butler/memory.js');
  const send = post ?? ((key: string, to: string, body: string) => {
    const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
    const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
    const store = m.openMsgStore(defaultMsgStorePath(stateRoot)); // the store of THIS state root (a temp root never mails the live one)
    try { appendOnce(store, key, () => ({ from: BUTLER_SEAT, to, kind: 'request', intent: 'request', refs: [key], body })); } finally { store.close(); }
  });
  const refire: Lever = (rx, now) => (require('../stage-capacity/levers.js') as typeof import('../stage-capacity/levers.js')).liveReviewQueuedRefire(stateRoot, reviewFacts)
    .pull({ now, actor: address, flow: { kpi: rx.kpi, value: null, target: 0 } as never });
  return { 'review-queued-refire': refire, 'reviewer-swap': b.reviewerSwapLever(b.liveReviewSwapPorts(stateRoot, reviewFacts)), 'judge-evidence-rerequest': judgeEvidenceRerequestLever(butlerHome(stateRoot), send) };
}

/** The shared tick door's call (fail-open): the hook for this sub's address · null = not a governed sub or the hook failed (why). */
export function liveSubRxTick(stateRoot: string, address: string | null | undefined, now = new Date()): { result: SubRxResult | null; why: string | null } {
  if (!address) return { result: null, why: null };
  try {
    const { subRxTick, loadRxLeverPolicy } = require('./rx-sub-hook.js') as typeof import('./rx-sub-hook.js');
    const policy = loadRxLeverPolicy();
    // JUDGE-SELF-BREACH-ALIAS: a worker whose address #49137 aliased to a merged lead (PR-LEAD → RUN-DOCTOR · RAIL-CANARY →
    // RELEASE-ROCKET · JUDGE-BUTLER → REVIEW-LOOP) does not tick the lead's TC rows from its own home — the lead's tick does.
    // The alias resolves mail, not who acts. An address with its own row keeps it.
    const raw = address.trim().toUpperCase();
    if (!policy.levers[raw] && organId(raw) !== raw) return { result: null, why: null };
    address = organId(address);
    const governed = !!policy.levers[address];
    const { liveRepairGoal } = require('../director-catch/surgery-live.js') as typeof import('../director-catch/surgery-live.js');
    const result = subRxTick({ stateRoot, actor: address, now, policy, repair: liveRepairGoal(stateRoot, address),
      levers: governed ? liveLevers(address, stateRoot) : {},
      organIds: governed ? undefined : [policy.organ] });
    // Keep idle mail-only actors silent while still inspecting their TC prescriptions.
    return { result: governed || result.carded?.length || result.incidents.length ? result : null, why: null };
  } catch (e) { return { result: null, why: `rx hook failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
}

/** The shared tick door's call by loop-agent id (the address comes from the loop-agent facts · liaison) · fail-open. */
export function liveSubRxTickFor(stateRoot: string, agentId: string, now = new Date()): { result: SubRxResult | null; why: string | null } {
  try {
    agentId = loopDirectoryId(agentId);
    const { readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const address = readLoopAgentFacts().find(a => a.id === agentId)?.address ?? null;
    return liveSubRxTick(stateRoot, address, now);
  } catch (e) { return { result: null, why: `rx hook failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
}

/** r1 should-3: the shared tick door's whole hook step, on every door (v3 compiled · v3 uncompiled · v2 card) — fail-open: nothing
 *  thrown here reaches the tick. Writes <home>/rx-levers-last.json when the sub is governed (or the hook failed) and returns the
 *  summary the door merges into its printed report (empty = nothing to say). `hook` is injectable for the edge scenes. */
export function subRxAtDoor(stateRoot: string, agentId: string, home: string, now = new Date(),
  hook: (stateRoot: string, agentId: string, now: Date) => { result: SubRxResult | null; why: string | null } = liveSubRxTickFor,
  // COORD-ACT-BODY-COMMON: after the TC rows, the coordinator's OWN flow breach → its own lever (kit/elan-organ/self-breach-act) ·
  // same fail-open contract · injectable for the scenes
  selfHook: (stateRoot: string, agentId: string, now: Date, makeLevers?: typeof import('./self-breach-act.js').liveSelfLevers) => { result: SelfBreachResult | null; why: string | null } = liveSelfBreachTickLazy,
  // SUPER-COORDINATOR-COVERS-SUBS: last, the super's cover step over its subs' «can't» (kit/elan-organ/super-cover) · same fail-open contract
  coverHook: (stateRoot: string, agentId: string, now: Date) => { results: CoverTickResult[]; why: string | null } = liveSuperCoverLazy,
  makeLevers?: typeof import('./self-breach-act.js').liveSelfLevers): DoorSummary {
  let r: { result: SubRxResult | null; why: string | null };
  try { r = hook(stateRoot, agentId, now); } catch (e) { r = { result: null, why: `rx hook failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
  const said = r.result && (r.result.carded?.length || r.result.pulled.length || r.result.handedUp.length || r.result.held.length || r.result.incidents.length);
  const summary: DoorSummary = said ? { rxLevers: r.result! } : r.why ? { rxLevers: { error: r.why } } : {};
  let sb: { result: SelfBreachResult | null; why: string | null };
  try { sb = selfHook(stateRoot, agentId, now, makeLevers); } catch (e) { sb = { result: null, why: `self-breach door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
  if (sb.result && (sb.result.pulled.length || sb.result.failed.length || sb.result.verified.length || sb.result.escalated || sb.result.incident)) summary.selfBreach = sb.result;
  else if (sb.why) summary.selfBreach = { error: sb.why };
  if (sb.result || sb.why) {
    try {
      const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'self-breach-last.json'), JSON.stringify({ at: now.toISOString(), ...(sb.result ? { result: sb.result } : { error: sb.why }) }));
    } catch { /* observation only */ }
  }
  if (r.result || r.why) {
    try {
      const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'rx-levers-last.json'), JSON.stringify({ at: now.toISOString(), ...summary }));
    } catch { /* observation only */ }
  }
  let cv: { results: CoverTickResult[]; why: string | null };
  try { cv = coverHook(stateRoot, agentId, now); } catch (e) { cv = { results: [], why: `super-cover door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
  if (cv.why || cv.results.some(x => x.acted.length || x.carded.length || x.closed.length || x.incident || x.open.length)) summary.superCover = cv;
  if (cv.why || cv.results.length) {
    try {
      const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'super-cover-last.json'), JSON.stringify({ at: now.toISOString(), ...cv }));
    } catch { /* observation only */ }
  }
  return summary;
}
/** One text line for the door's human output (empty = nothing pulled / handed up). */
export function rxDoorLine(s: DoorSummary): string {
  const self = s.selfBreach ? (require('./self-breach-act.js') as typeof import('./self-breach-act.js')).selfBreachLine(s.selfBreach) : '';
  const rx = rxOnlyLine(s.rxLevers);
  const cover = s.superCover ? (require('./super-cover.js') as typeof import('./super-cover.js')).superCoverLine(s.superCover) : '';
  return [rx, self, cover].filter(Boolean).join('\n');
}
function rxOnlyLine(x: SubRxResult | { error: string } | undefined): string {
  if (!x) return '';
  if ('error' in x) return `  TC 처방 훅 오류: ${x.error}`;
  return `  TC 처방: 당김 ${x.pulled.length}${x.pulled.length ? ` (${x.pulled.map(p => p.lever).join(', ')})` : ''} · 상향 ${x.handedUp.length} · 보류 ${x.held.length} · 원장 사건 ${x.incidents.length}`;
}
