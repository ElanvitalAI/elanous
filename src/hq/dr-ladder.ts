// DR-DETECT-DECIDE (0.4.14 P0 · GUARDIAN · 대표 12-13 11:2x) — the emergency detect → decide ladder on the control host.
// «본부가 헬시하지 않을 때 텔레그램으로 전달하고 바로 비상 전환 판단으로 1시간 이내 · 본부 문제·대기 healthy이면 대기로 · 둘 다 문제면
//  클라우드 본부 · 지금은 합성 이벤트로 트리거» — 대표 12-13.
//
// Graph = graphs/hq/dr-detect-decide.yaml (probe → judge → route → decide/notify → record) · numbers = graphs/policies/hq-dr-ladder.yaml.
// The control host runs this with no HQ dependency: it reads only its own lease file (the holder renews it from outside), probes
// over the tailnet, writes its own ledger and decision files, and sends telegram with its own config. The decision file
// (INTERFACES §3 · DEC-*.json ⊕ event hq.dr.decision) is the promotion graph's input; this ladder never moves the lease itself.
//
// 세 얼굴: 관측 = <state_dir>/ledger.jsonl (one row per tick: observation · classification · action · reason · cards)
//          판단 근거 = drLadderStep (pure · policy numbers) — dual detection for the standby rung (the standby's own heartbeat view),
//                      the holder's stale lease renewal for the cloud rung, a control-host self check before any «down»
//          수복과 인계 = DEC file → promotion graph (dry-run until the live start signal) · a returning old HQ stays fenced (lease
//                      generation) and gets an R_RETURN proposal for OP, never an automatic return.
// No shadow mode: the ladder decides for real every tick; only the promotion execution reads promotion.dry_run.
import { spawnTailnetStatus } from '../kit/tailnet-status.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { appendTriggerEvent } from '../loops/trigger-events.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../nexus/default-port.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { readGraphFile } from '../graph-v2/graph-document.js';

export const DR_LADDER_GRAPH = resolve(import.meta.dir, '../../graphs/hq/dr-detect-decide.yaml');
export const DR_LADDER_POLICY = resolve(import.meta.dir, '../../graphs/policies/hq-dr-ladder.yaml');

export type Scenario = 'A_MSB1' | 'B_CLOUD' | 'R_RETURN' | 'NONE';
export type HqState = 'up' | 'degraded' | 'down' | 'unknown';
export type StandbyState = 'up' | 'down' | 'unknown';
export type Approval = 'pending' | 'yes' | 'no' | 'auto';

export interface DrLadderPolicy {
  tickSec: number;
  hq: { renewStaleSec: number; probeTimeoutSec: number; healthPort: number; healthPath: string };
  standby: { viewFreshSec: number };
  ladder: { confirmChecks: number; decideAfterMin: number; deadlineMin: number; recoverChecks: number; returnStableMin: number };
  approval: Record<'A_MSB1' | 'B_CLOUD' | 'R_RETURN', { by: 'OP' | 'CROWN'; autoAfterMin: number | null }>;
  promotion: { dryRun: boolean; cloudTarget: string };
  telegram: { channel: string; testChannel: string; simMark: string; unsentMax: number };
  paths: { livenessLedger: string; stateDir: string; decisionsDir: string; hold: string; lease: string };
}

const num = (v: unknown, w: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`hq-dr-ladder: ${w} must be a non-negative number`); return v; };
const str = (v: unknown, w: string): string => { if (typeof v !== 'string' || !v) throw new Error(`hq-dr-ladder: ${w} must be a string`); return v; };
const obj = (v: unknown, w: string): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`hq-dr-ladder: ${w} must be a map`); return v as Record<string, unknown>; };

/** One reader of graphs/policies/hq-dr-ladder.yaml — fail closed on a bad value (a guessed threshold is worse than none). */
export function loadDrLadderPolicy(path = DR_LADDER_POLICY): DrLadderPolicy {
  const d = obj(parse(readFileSync(path, 'utf8')), 'root');
  const hq = obj(d.hq, 'hq'); const sb = obj(d.standby, 'standby'); const l = obj(d.ladder, 'ladder');
  const ap = obj(d.approval, 'approval'); const pr = obj(d.promotion, 'promotion'); const tg = obj(d.telegram, 'telegram'); const p = obj(d.paths, 'paths');
  const rung = (k: 'A_MSB1' | 'B_CLOUD' | 'R_RETURN') => {
    const r = obj(ap[k], `approval.${k}`);
    const by = str(r.by, `approval.${k}.by`);
    if (by !== 'OP' && by !== 'CROWN') throw new Error(`hq-dr-ladder: approval.${k}.by must be OP or CROWN`);
    return { by, autoAfterMin: r.auto_after_min === null || r.auto_after_min === undefined ? null : num(r.auto_after_min, `approval.${k}.auto_after_min`) } as const;
  };
  const policy: DrLadderPolicy = {
    tickSec: num(d.tick_sec, 'tick_sec'),
    hq: { renewStaleSec: num(hq.renew_stale_sec, 'hq.renew_stale_sec'), probeTimeoutSec: num(hq.probe_timeout_sec, 'hq.probe_timeout_sec'),
      healthPort: num(hq.health_port ?? DEFAULT_NEXUS_HTTP_PORT, 'hq.health_port'), healthPath: typeof hq.health_path === 'string' ? hq.health_path : '/v1/health' },
    standby: { viewFreshSec: num(sb.view_fresh_sec, 'standby.view_fresh_sec') },
    ladder: { confirmChecks: Math.max(1, num(l.confirm_checks, 'ladder.confirm_checks')), decideAfterMin: num(l.decide_after_min, 'ladder.decide_after_min'),
      deadlineMin: num(l.deadline_min, 'ladder.deadline_min'), recoverChecks: Math.max(1, num(l.recover_checks, 'ladder.recover_checks')),
      returnStableMin: num(l.return_stable_min, 'ladder.return_stable_min') },
    approval: { A_MSB1: rung('A_MSB1'), B_CLOUD: rung('B_CLOUD'), R_RETURN: rung('R_RETURN') },
    promotion: { dryRun: pr.dry_run !== false, cloudTarget: typeof pr.cloud_target === 'string' ? pr.cloud_target : 'hq-cloud' },
    telegram: { channel: str(tg.channel, 'telegram.channel'), testChannel: str(tg.test_channel, 'telegram.test_channel'), simMark: str(tg.sim_mark, 'telegram.sim_mark'), unsentMax: num(tg.unsent_max, 'telegram.unsent_max') },
    paths: { livenessLedger: str(p.liveness_ledger === undefined ? 'liveness.jsonl' : p.liveness_ledger, 'paths.liveness_ledger'), stateDir: str(p.state_dir, 'paths.state_dir'), decisionsDir: str(p.decisions_dir, 'paths.decisions_dir'), hold: str(p.hold, 'paths.hold'), lease: str(p.lease, 'paths.lease') },
  };
  // 대표 «1시간 이내»: every automatic approval must land before the deadline, and the decision card before both.
  for (const k of ['A_MSB1', 'B_CLOUD'] as const) {
    const a = policy.approval[k].autoAfterMin;
    if (a === null || a >= policy.ladder.deadlineMin || a < policy.ladder.decideAfterMin)
      throw new Error(`hq-dr-ladder: approval.${k}.auto_after_min must be in [decide_after_min, deadline_min)`);
  }
  return policy;
}

// ── observation ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DrObservation {
  /** epoch seconds */
  at: number;
  /** The control host's own tailnet is up — without it every «down» is our own outage, never the HQ's. */
  self: { tailnet: boolean };
  lease: { holder: string; generation: number; renewAgeSec: number | null } | null;
  hq: { host: string; health: boolean | null; ping: boolean | null };
  standby: { host: string; ping: boolean | null; viewAgeSec: number | null; viewsHqReachable: boolean | null };
  /** The current lease holder, probed only when it is not the incident's HQ (after a promotion moved the lease) — the new HQ's own health. */
  holder?: { host: string; health: boolean | null; ping: boolean | null } | null;
}

export function classifyHq(o: DrObservation, p: DrLadderPolicy): HqState {
  if (!o.self.tailnet) return 'unknown';
  if (o.hq.health === true) return 'up';
  if (o.hq.health === null && o.hq.ping === null) return 'unknown';
  // A holder that still renews its lease on the control host is alive and writing — never «down», whatever our ping says.
  // The lease moved off this host (a promotion): the renew clock is the new holder's, never this host's — judge by ping alone.
  if (o.lease && o.lease.holder !== o.hq.host) return o.hq.ping === false ? 'down' : o.hq.ping === true ? 'degraded' : 'unknown';
  // An unreadable lease or a missing/future renew time is no evidence the HQ stopped writing — hold, never «down».
  if (!o.lease || o.lease.renewAgeSec === null || o.lease.renewAgeSec === undefined || o.lease.renewAgeSec < 0) return 'unknown';
  return o.lease.renewAgeSec > p.hq.renewStaleSec ? 'down' : 'degraded';
}

/** The promoted HQ (lease holder = the A target) is really gone: health ✗ · ping ✗ · its lease renew stale. Anything less is not evidence. */
export function newHolderDown(o: DrObservation, p: DrLadderPolicy, target: string): boolean {
  if (!o.self.tailnet || !o.lease || o.lease.holder !== target || !o.holder || o.holder.host !== target) return false;
  return o.holder.health === false && o.holder.ping === false && o.lease.renewAgeSec !== null && o.lease.renewAgeSec > p.hq.renewStaleSec;
}

export function classifyStandby(o: DrObservation, p: DrLadderPolicy): StandbyState {
  if (!o.self.tailnet || !o.standby.host) return 'unknown';
  if (o.standby.ping === true && o.standby.viewAgeSec !== null && o.standby.viewAgeSec <= p.standby.viewFreshSec) return 'up';
  if (o.standby.ping === false) return 'down';
  return 'unknown';
}

// ── state ⊕ step (pure) ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface DrDecisionState {
  id: string; scenario: Scenario; target: string; decidedAt: number; approval: Approval; startedAt?: number; generation: number;
  /** The host this decision fences — the current lease holder (after A_MSB1 that is the promoted standby, not the incident's old HQ). */
  demote?: string;
}
export interface DrIncident {
  id: string; holder: string; generation: number; firstSeenAt: number; consecutive: number; goodStreak: number; worst: HqState;
  alertedAt?: number; decision?: DrDecisionState; holdCardAt?: number; partitionCardAt?: number; fencedCardAt?: number;
  upSince?: number; returnProposedAt?: number; leaseMovedTo?: string; standbyUnknownCardAt?: number;
}
/** unsent = cards whose Telegram send failed — re-sent first on the next tick until delivered (bounded). */
export interface DrState { version: 1; incident: DrIncident | null; lastTickAt?: number; unsent?: DrCard[] }

export type CardKind = 'suspect' | 'decision' | 'start' | 'hold' | 'partition' | 'standby-unknown' | 'recovered' | 'cancelled' | 'fenced' | 'lease-moved' | 'return';
export interface DrCard { kind: CardKind; text: string }
export interface DrDecisionWrite {
  id: string; scenario: Scenario; target: string; approval: Approval; by: 'OP' | 'CROWN'; firstSeenAt: number; decidedAt: number;
  consecutive: number; reason: string; fence: { demote: string; leaseGeneration: number } | null;
}
export interface DrStep {
  next: DrState; hq: HqState; standby: StandbyState; action: string; reason: string; cards: DrCard[]; decisions: DrDecisionWrite[];
}

const pad = (n: number) => String(n).padStart(2, '0');
/** KST wall clock — the ledger and every card speak KST (+9h · the Z time is never printed to 대표). */
export function kst(sec: number): { full: string; hm: string; compact: string } {
  const d = new Date((sec + 9 * 3600) * 1000);
  const ymd = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return { full: `${ymd} ${hm}:${pad(d.getUTCSeconds())} KST`, hm,
    compact: `${ymd.replaceAll('-', '')}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}` };
}

const HQ_WORD: Record<HqState, string> = { up: 'healthy', degraded: 'degraded (host reachable · Nexus unavailable)', down: 'unreachable', unknown: 'unknown' };
const SB_WORD: Record<StandbyState, string> = { up: 'healthy', down: 'unreachable', unknown: 'unknown' };

/**
 * One tick of the ladder. Pure: the caller supplies the observation, the hold flag and the clock.
 * suspect card after confirm_checks bad ticks → decision (scenario ⊕ target ⊕ approval pending) after decide_after_min when the HQ is
 * DOWN → automatic approval at approval.<scenario>.auto_after_min (< deadline_min) unless held → a returning old HQ stays fenced.
 */
export function drLadderStep(state: DrState, o: DrObservation, p: DrLadderPolicy, hold: boolean, sim = false): DrStep {
  const mk = sim ? `${p.telegram.simMark} ` : '';
  const now = o.at;
  const hq = classifyHq(o, p);
  const standby = classifyStandby(o, p);
  const cards: DrCard[] = []; const decisions: DrDecisionWrite[] = [];
  const inc0 = state.incident;
  const out = (incident: DrIncident | null, action: string, reason: string): DrStep =>
    ({ next: { version: 1, incident, lastTickAt: now }, hq, standby, action, reason, cards, decisions });
  // Fast handback bypasses this ladder when no promotion has started. Keep a started promotion under watch for fencing and R_RETURN.
  const lease = o.lease;
  const externalHandback = Boolean(
    inc0 && lease && lease.holder && lease.holder !== inc0.holder && lease.holder !== inc0.decision?.target
    && o.self.tailnet && o.holder?.host === lease.holder && o.holder.health === true
    && lease.renewAgeSec !== null && lease.renewAgeSec >= 0 && lease.renewAgeSec <= p.hq.renewStaleSec,
  );
  if (externalHandback && (!inc0!.decision || inc0!.decision.approval === 'pending')) {
    const d = inc0!.decision;
    if (d) {
      decisions.push(write(inc0!, { ...d, scenario: 'NONE', target: lease!.holder, approval: 'no' },
        `Healthy lease holder ${lease!.holder} replaced ${inc0!.holder} · ${d.scenario} cancelled before execution`));
      cards.push({ kind: 'cancelled', text: `${mk}✅ Healthy lease holder ${lease!.holder} replaced ${inc0!.holder} · ${d.scenario} (${d.id}) cancelled` });
    }
    return { ...out(null, 'handback', `Healthy lease holder ${lease!.holder} replaced ${inc0!.holder} — incident closed`), hq: 'up' };
  }
  if (hq === 'unknown') return out(inc0, 'hold-unknown', o.self.tailnet ? 'HQ probe gave no answer either way — no count' : 'control host tailnet down — our outage, never the HQ\'s');
  const bad = hq !== 'up';
  if (!inc0) {
    if (!bad) return out(null, 'healthy', 'HQ health 200');
    const inc: DrIncident = { id: `INC-${kst(now).compact}`, holder: o.hq.host, generation: o.lease?.generation ?? 0, firstSeenAt: now, consecutive: 1, goodStreak: 0, worst: hq };
    if (p.ladder.confirmChecks <= 1) { inc.alertedAt = now; cards.push(suspectCard(inc, hq, standby, o, p, mk)); }
    return out(inc, 'observe', `HQ ${hq} — first unhealthy tick (confirm ${p.ladder.confirmChecks})`);
  }
  const inc: DrIncident = { ...inc0, ...(inc0.decision ? { decision: { ...inc0.decision } } : {}) };
  // The lease moved off the old holder (the promotion graph's acquire) — the fence is in place; say so once.
  if (o.lease && o.lease.holder !== inc.holder && inc.leaseMovedTo !== o.lease.holder) {
    inc.leaseMovedTo = o.lease.holder;
    cards.push({ kind: 'lease-moved', text: `🛡️ Lease transferred — ${inc.holder} → ${o.lease.holder} (generation ${o.lease.generation}) · Old HQ writes are fenced · ${inc.id}` });
  }
  const elapsedMin = (now - inc.firstSeenAt) / 60;
  const deadline = kst(inc.firstSeenAt + p.ladder.deadlineMin * 60).hm;
  // After A_MSB1 the lease sits on the standby — it IS the HQ now, so its own health decides the cloud rung (whatever the old HQ does).
  const d0 = inc.decision;
  if (d0 && d0.scenario === 'A_MSB1' && newHolderDown(o, p, d0.target)) {
    if (bad) { inc.consecutive += 1; inc.goodStreak = 0; delete inc.upSince; }
    return decide(inc, 'B_CLOUD', p.promotion.cloudTarget, `New HQ ${d0.target} (lease holder) unreachable after A_MSB1 · Cloud HQ supersedes ${d0.id}`,
      { demote: o.lease!.holder, generation: o.lease!.generation });
  }
  if (bad) {
    inc.consecutive += 1; inc.goodStreak = 0; delete inc.upSince;
    if (hq === 'down') inc.worst = 'down';
    if (inc.alertedAt === undefined && inc.consecutive >= p.ladder.confirmChecks) { inc.alertedAt = now; cards.push(suspectCard(inc, hq, standby, o, p, mk)); }
    const d = inc.decision;
    if (!d) {
      if (hq !== 'down') return out(inc, 'observe-degraded', 'HQ machine answers or still renews its lease — no promotion while it can write');
      if (elapsedMin < p.ladder.decideAfterMin || inc.consecutive < p.ladder.confirmChecks) return out(inc, 'observe', `HQ down ${elapsedMin.toFixed(0)}m · decide at ${p.ladder.decideAfterMin}m`);
      // Dual detection for the standby rung: the standby's own heartbeat must also see the HQ gone (a control-host-only blackout is not an HQ outage).
      if (standby === 'up' && o.standby.viewsHqReachable !== false) {
        if (inc.partitionCardAt === undefined) { inc.partitionCardAt = now; cards.push({ kind: 'partition', text: `${mk}⚠️ HQ unreachable from control only · Standby ${o.standby.host} still sees HQ · Promotion requires corroboration · ${inc.id}` }); }
        return out(inc, 'partition', 'standby still sees the HQ — single-sided detection never promotes');
      }
      // The cloud rung needs explicit evidence the standby is gone (ping ✗). 'unknown' (stale heartbeat · no standby configured) holds.
      if (standby === 'unknown') {
        if (inc.standbyUnknownCardAt === undefined) { inc.standbyUnknownCardAt = now; cards.push({ kind: 'standby-unknown', text: `${mk}⚠️ HQ ${inc.holder} unreachable · Standby ${o.standby.host || 'unconfigured'} state unknown · No automatic promotion without standby evidence · Hold file or OP decides · ${inc.id}` }); }
        return out(inc, 'standby-unknown', 'standby state unknown — no cloud promotion without explicit standby-down evidence');
      }
      const scenario: Scenario = standby === 'up' ? 'A_MSB1' : 'B_CLOUD';
      return decide(inc, scenario, scenario === 'A_MSB1' ? o.standby.host : p.promotion.cloudTarget,
        scenario === 'A_MSB1' ? `HQ ${inc.holder} unreachable and standby ${o.standby.host} healthy (corroborated)` : `HQ ${inc.holder} unreachable and standby ${o.standby.host || 'unconfigured'} ${SB_WORD[standby]} → cloud HQ`);
    }
    // A decision exists. The standby died before or after its start → the cloud rung (once).
    // Only a standby that is really DOWN (ping ✗) escalates. 'unknown' right after the A promotion is the lease acquire emptying the
    // standby's views (it is the HQ now) — and once the lease sits on the A target, the cloud rung would be a second promotion.
    const leaseOnStandby = !!o.lease && o.lease.holder === d.target;
    if (d.scenario === 'A_MSB1' && standby === 'down' && !leaseOnStandby && !externalHandback) {
      return decide(inc, 'B_CLOUD', p.promotion.cloudTarget, `Standby ${d.target} also ${SB_WORD[standby]} · Cloud HQ supersedes A_MSB1 (${d.id})`);
    }
    if (d.approval === 'pending') {
      if (hold) {
        if (inc.holdCardAt === undefined) { inc.holdCardAt = now; cards.push({ kind: 'hold', text: `${mk}⏸️ Promotion held by hold file · ${d.scenario} → ${d.target} · ${d.id} · Remove the file to reconsider automatic approval on the next tick` }); }
        return out(inc, 'held', 'hold file present — the pending decision waits for CROWN or OP');
      }
      const autoAt = p.approval[d.scenario as 'A_MSB1' | 'B_CLOUD'].autoAfterMin ?? p.ladder.deadlineMin;
      if (elapsedMin >= autoAt) {
        d.approval = 'auto'; d.startedAt = now;
        decisions.push(write(inc, d, `No response after ${autoAt} minutes · Automatically approved · Deadline ${deadline}`));
        cards.push({ kind: 'start', text: `${mk}▶️ Promotion start · ${d.scenario} → ${d.target} · Automatically approved after ${autoAt} minutes without a response · Deadline ${deadline} · ${d.id}${p.promotion.dryRun ? ' · dry run' : ''}` });
        return out(inc, 'approve-auto', `no answer by ${autoAt}m — automatic approval before the ${p.ladder.deadlineMin}m deadline`);
      }
      return out(inc, 'pending', `decision ${d.id} pending · auto at ${autoAt}m`);
    }
    return out(inc, 'promoting', `decision ${d.id} ${d.approval} — the promotion graph owns execution`);
  }
  // Healthy tick inside an incident.
  inc.goodStreak += 1; inc.upSince ??= now; inc.consecutive = 0; // «consecutive» bad ticks — a healthy tick breaks the run
  const d = inc.decision;
  if (!d || d.approval === 'pending') {
    if (inc.goodStreak < p.ladder.recoverChecks) return out(inc, 'recovering', `HQ up ${inc.goodStreak}/${p.ladder.recoverChecks}`);
    const minutes = Math.max(1, Math.round((now - inc.firstSeenAt) / 60));
    if (d) {
      decisions.push(write(inc, { ...d, scenario: 'NONE', target: inc.holder, approval: 'no' }, `HQ recovered · ${d.scenario} cancelled before execution`));
      cards.push({ kind: 'cancelled', text: `${mk}✅ HQ ${inc.holder} recovered · ${d.scenario} (${d.id}) cancelled · Outage ${minutes} minutes` });
    } else if (inc.alertedAt !== undefined) {
      const none = noneDecision(inc, now, `HQ recovered after ${minutes} minutes · No promotion`);
      decisions.push(none);
      cards.push({ kind: 'recovered', text: `${mk}✅ HQ ${inc.holder} healthy after ${p.ladder.recoverChecks} checks · No promotion · Outage ${minutes} minutes · ${inc.id}` });
    }
    return out(null, 'recovered', `HQ up ${inc.goodStreak} ticks — incident closed${inc.alertedAt === undefined ? ' silently (blip)' : ''}`);
  }
  // The promotion started and the old HQ answers again: never two HQs. The lease generation fences it; a return is OP's call.
  if (inc.fencedCardAt === undefined) {
    inc.fencedCardAt = now;
    cards.push({ kind: 'fenced', text: `${mk}🛡️ Former HQ ${inc.holder} is responding · ${d.target} (${d.scenario}) owns writes · The lease generation fences the former HQ · After ${p.ladder.returnStableMin} stable minutes, R_RETURN requires OP approval` });
  }
  if (inc.returnProposedAt === undefined && now - inc.upSince >= p.ladder.returnStableMin * 60) {
    inc.returnProposedAt = now;
    const r: DrDecisionState = { id: `DEC-${kst(now).compact}`, scenario: 'R_RETURN', target: inc.holder, decidedAt: now, approval: 'pending', generation: o.lease?.generation ?? inc.generation };
    decisions.push(write(inc, r, `Former HQ ${inc.holder} stable for ${p.ladder.returnStableMin} minutes · Return proposed for manual approval`));
    cards.push({ kind: 'return', text: `${mk}↩️ R_RETURN proposed · ${d.target} → ${inc.holder} · Stable for ${p.ladder.returnStableMin} minutes · OP approval required · ${r.id}` });
    return out(inc, 'propose-return', 'old HQ stable — R_RETURN proposed to OP');
  }
  return out(inc, 'fenced', 'old HQ answers while the promotion holds — fenced, waiting for R_RETURN');

  function decide(i: DrIncident, scenario: Scenario, target: string, reason: string, fence?: { demote: string; generation: number }): DrStep {
    const rung = p.approval[scenario as 'A_MSB1' | 'B_CLOUD'];
    const dec: DrDecisionState = { id: `DEC-${kst(now).compact}`, scenario, target, decidedAt: now, approval: 'pending', generation: fence?.generation ?? i.generation,
      ...(fence ? { demote: fence.demote } : {}) };
    i.decision = dec; delete i.holdCardAt;
    decisions.push(write(i, dec, reason));
    const autoAt = kst(i.firstSeenAt + (rung.autoAfterMin ?? p.ladder.deadlineMin) * 60).hm;
    cards.push({ kind: 'decision', text: `${mk}🧭 Emergency decision ${scenario} · Promote ${target} · Reason: ${reason} · Approver ${rung.by} · Automatic approval at ${autoAt} without a response · Deadline ${deadline} · ${dec.id}${p.promotion.dryRun ? ' · dry-run' : ''}` });
    return out(i, `decide-${scenario}`, reason);
  }
  function write(i: DrIncident, dd: DrDecisionState, reason: string): DrDecisionWrite {
    const by = dd.scenario === 'NONE' ? 'OP' : p.approval[dd.scenario as 'A_MSB1' | 'B_CLOUD' | 'R_RETURN'].by;
    return { id: dd.id, scenario: dd.scenario, target: dd.target, approval: dd.approval, by, firstSeenAt: i.firstSeenAt, decidedAt: dd.decidedAt,
      consecutive: i.consecutive, reason, fence: dd.scenario === 'A_MSB1' || dd.scenario === 'B_CLOUD' ? { demote: dd.demote ?? i.holder, leaseGeneration: dd.generation } : null };
  }
  function noneDecision(i: DrIncident, at: number, reason: string): DrDecisionWrite {
    return { id: `DEC-${kst(at).compact}`, scenario: 'NONE', target: i.holder, approval: 'no', by: 'OP', firstSeenAt: i.firstSeenAt, decidedAt: at, consecutive: i.consecutive, reason, fence: null };
  }
}

function suspectCard(inc: DrIncident, hq: HqState, sb: StandbyState, o: DrObservation, p: DrLadderPolicy, mk: string): DrCard {
  const renew = o.lease?.renewAgeSec == null ? 'unknown' : `${Math.round(o.lease.renewAgeSec / 60)} minutes ago`;
  const decideAt = kst(inc.firstSeenAt + p.ladder.decideAfterMin * 60).hm;
  const deadline = kst(inc.firstSeenAt + p.ladder.deadlineMin * 60).hm;
  return { kind: 'suspect', text: `${mk}🚨 Suspected HQ outage · ${inc.holder} ${HQ_WORD[hq]} for ${inc.consecutive} consecutive checks (Nexus ${o.hq.health ? '✓' : '✗'} · ping ${o.hq.ping ? '✓' : '✗'} · lease renewal ${renew}) · Standby ${o.standby.host || 'unconfigured'} ${SB_WORD[sb]} · First detected ${kst(inc.firstSeenAt).hm} · Decision ${decideAt} · Start deadline ${deadline} · Hold file on control host ${p.paths.hold} · ${inc.id}` };
}

// ── decision file (INTERFACES §3) ────────────────────────────────────────────────────────────────────────────────────────

export interface DrDecisionFile {
  decision_id: string; source: 'synthetic' | 'live'; universe: 'test' | 'ops'; scenario: Scenario;
  probes: Record<string, 'up' | 'down' | 'unknown'>; consecutive: number; first_seen_kst: string; decided_kst: string; deadline_kst: string;
  target: string; approval: { required: boolean; by: 'CROWN' | 'OP'; card_id: string; state: Approval }; dry_run: boolean; reason: string;
  /** Additive (DR-DETECT-DECIDE): the lease generation the promotion must CAS past · the host it fences. */
  fence: { demote: string; lease_generation: number } | null;
  incident_id: string; control_host: string;
}

export function decisionFile(w: DrDecisionWrite, step: DrStep, o: DrObservation, p: DrLadderPolicy, ctx: { synthetic: boolean; incidentId: string; controlHost: string; cardId: string }): DrDecisionFile {
  const probeWord = (s: HqState | StandbyState): 'up' | 'down' | 'unknown' => s === 'up' ? 'up' : s === 'unknown' ? 'unknown' : 'down';
  return {
    decision_id: w.id, source: ctx.synthetic ? 'synthetic' : 'live', universe: ctx.synthetic ? 'test' : 'ops', scenario: w.scenario,
    probes: { ...(o.hq.host ? { [o.hq.host]: probeWord(step.hq) } : {}), ...(o.standby.host ? { [o.standby.host]: probeWord(step.standby) } : {}), [ctx.controlHost]: 'up' },
    consecutive: w.consecutive, first_seen_kst: kst(w.firstSeenAt).full, decided_kst: kst(w.decidedAt).full,
    deadline_kst: kst(w.firstSeenAt + p.ladder.deadlineMin * 60).full, target: w.target,
    approval: { required: w.scenario !== 'NONE', by: w.by, card_id: ctx.cardId, state: w.approval },
    // Synthetic is always dry-run; live follows promotion.dry_run until the DR lead's start signal.
    dry_run: ctx.synthetic || p.promotion.dryRun, reason: w.reason,
    fence: w.fence ? { demote: w.fence.demote, lease_generation: w.fence.leaseGeneration } : null,
    incident_id: ctx.incidentId, control_host: ctx.controlHost,
  };
}

// ── ports: probes · telegram · files ─────────────────────────────────────────────────────────────────────────────────────


const homePath = (rel: string, home = homedir()) => isAbsolute(rel) ? rel : join(home, rel);

interface LeaseFile { holder?: string; generation?: number; renewedAt?: number; views?: Record<string, { target?: string; reachable?: boolean; at?: number }> }

/** Live probes from the control host: its own lease file ⊕ tailscale ping ⊕ the holder's nexus health over MagicDNS. Never ssh, never the HQ's ledgers. */
export function liveObserver(p: DrLadderPolicy, o: { standby: string; leasePath?: string; tailscale?: string; now?: () => number }): (state: DrState) => DrObservation {
  const bin = o.tailscale ?? 'tailscale';
  const t = p.hq.probeTimeoutSec;
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8', timeout: (t + 5) * 1000 });
  const ping = (host: string): boolean => { const r = run(bin, ['ping', '-c', '1', '--timeout', `${t}s`, host]); return r.status === 0 && /\bpong\b/.test(r.stdout ?? ''); };
  return (state) => {
    const at = Math.floor((o.now ?? (() => Date.now() / 1000))());
    let suffix = ''; let tailnet = false;
    try {
      const s = JSON.parse(spawnTailnetStatus({ binary: bin, timeout: (t + 5) * 1000 }).stdout || '{}') as { BackendState?: string; MagicDNSSuffix?: string };
      tailnet = s.BackendState === 'Running'; suffix = s.MagicDNSSuffix ?? '';
    } catch { tailnet = false; }
    let lease: LeaseFile = {};
    try { lease = JSON.parse(readFileSync(o.leasePath ?? homePath(p.paths.lease), 'utf8')) as LeaseFile; } catch { lease = {}; }
    const host = state.incident?.holder ?? lease.holder ?? '';
    const health = !host || !suffix ? null : (() => {
      const r = run('curl', ['-s', '-o', '/dev/null', '-m', String(t), '-w', '%{http_code}', `https://${host}.${suffix}:${p.hq.healthPort}${p.hq.healthPath}`]);
      return (r.stdout ?? '').trim() === '200';
    })();
    const hqPing = host ? ping(host) : null;
    const moved = !!lease.holder && !!host && lease.holder !== host;
    const holderHealth = !moved || !suffix ? null : (() => {
      const r = run('curl', ['-s', '-o', '/dev/null', '-m', String(t), '-w', '%{http_code}', `https://${lease.holder}.${suffix}:${p.hq.healthPort}${p.hq.healthPath}`]);
      return (r.stdout ?? '').trim() === '200';
    })();
    const view = o.standby ? lease.views?.[o.standby] : undefined;
    // Reject future timestamps (clock skew / corrupt lease) rather than clamping to 0s fresh.
    const ageSec = (ts: unknown): number | null =>
      typeof ts === 'number' && Number.isFinite(ts) && ts <= at ? at - ts : null;
    return {
      at, self: { tailnet },
      lease: lease.holder ? { holder: lease.holder, generation: lease.generation ?? 0, renewAgeSec: ageSec(lease.renewedAt) } : null,
      hq: { host, health, ping: hqPing },
      standby: { host: o.standby, ping: o.standby ? ping(o.standby) : null, viewAgeSec: ageSec(view?.at),
        viewsHqReachable: view && view.target === host && typeof view.reachable === 'boolean' ? view.reachable : null },
      holder: moved ? { host: lease.holder!, health: holderHealth, ping: ping(lease.holder!) } : null,
    };
  };
}

/** Telegram from the control host's own config (`<configDir>/config.json` telegram) — no HQ relay. The token is never printed. */
export function telegramSender(configDir: string, fetchImpl: typeof fetch = fetch): (text: string, channel: string) => Promise<{ sent: boolean; messageId?: number; why?: string }> {
  return async (text, channel) => {
    let cfg: { telegram?: { channels?: { name?: string; botToken?: string; chatId?: number | string }[]; testChannel?: { botToken?: string; chatId?: number | string; allowedUsers?: (number | string)[] }; homeChannel?: number | string } } = {};
    try { cfg = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')); } catch { return { sent: false, why: 'config unreadable' }; }
    const tg = cfg.telegram ?? {};
    const ch = channel === 'test'
      ? (tg.testChannel ? { botToken: tg.testChannel.botToken, chatId: tg.testChannel.chatId ?? tg.homeChannel ?? tg.testChannel.allowedUsers?.[0] } : undefined)
      : tg.channels?.find((c) => c.name === channel);
    if (!ch?.botToken || ch.chatId === undefined) return { sent: false, why: `no telegram channel ${channel}` };
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${ch.botToken}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: ch.chatId, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(15_000) });
      const j = await r.json() as { ok?: boolean; description?: string; result?: { message_id?: number } };
      return j.ok ? { sent: true, ...(j.result?.message_id ? { messageId: j.result.message_id } : {}) } : { sent: false, why: `telegram ${r.status} ${j.description ?? ''}`.trim() };
    } catch (error) { return { sent: false, why: String(error).slice(0, 160) }; }
  };
}

// ── graph handlers ⊕ one tick ────────────────────────────────────────────────────────────────────────────────────────────

export interface DrTickResult {
  status: string; runner: 'graph' | 'walker'; action: string; reason: string; hq: HqState; standby: StandbyState;
  cards: { kind: CardKind; sent: boolean; messageId?: number; why?: string }[]; decisions: string[]; incident: string | null;
}

type Handler = (ctx: { input?: unknown }) => Promise<{ ok: boolean; outcome: string; result?: unknown; error?: string }>;

export interface DrTickPorts {
  now(): number;
  observe(state: DrState): DrObservation;
  send(text: string, channel: string): Promise<{ sent: boolean; messageId?: number; why?: string }>;
  holdExists(): boolean;
  stateDir: string; decisionsDir: string; eventLedger: string; controlHost: string; synthetic: boolean;
}

function readState(dir: string): DrState {
  try { const s = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as DrState; return s && s.version === 1 ? s : { version: 1, incident: null }; }
  catch { return { version: 1, incident: null }; }
}
function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

export function drLadderHandlers(ports: DrTickPorts, policy: DrLadderPolicy, out: DrTickResult): Record<string, Handler> {
  let obs: DrObservation | undefined; let step: DrStep | undefined; let state: DrState = { version: 1, incident: null };
  // Cards to deliver this tick: last tick's failed sends first, then this step's. Whatever is not delivered stays in state.unsent.
  let pending: DrCard[] = [];
  return {
    'dr-probe': async () => {
      state = readState(ports.stateDir);
      obs = ports.observe(state);
      return { ok: true, outcome: 'ok', result: { hq: obs.hq.host, standby: obs.standby.host } };
    },
    'dr-judge': async () => {
      if (!obs) return { ok: false, outcome: 'fail', error: 'no observation' };
      step = drLadderStep(state, obs, policy, ports.holdExists(), ports.synthetic);
      Object.assign(out, { action: step.action, reason: step.reason, hq: step.hq, standby: step.standby, incident: step.next.incident?.id ?? state.incident?.id ?? null });
      // Do not replay obsolete outage cards after an external handback; still send any cancellation card from this step.
      pending = step.action === 'handback' ? [...step.cards] : [...(state.unsent ?? []), ...step.cards];
      return { ok: true, outcome: 'ok', result: { decide: step.decisions.length > 0, notify: pending.length > 0, action: step.action } };
    },
    'dr-decide': async () => {
      if (!step || !obs) return { ok: false, outcome: 'fail', error: 'no step' };
      for (const w of step.decisions) {
        const path = join(ports.decisionsDir, `${w.id}.json`);
        const file = decisionFile(w, step, obs, policy, { synthetic: ports.synthetic, incidentId: out.incident ?? '', controlHost: ports.controlHost, cardId: '' });
        writeJsonAtomic(path, file);
        try { appendTriggerEvent(ports.eventLedger, 'hq.dr.decision', { path, decision_id: w.id, scenario: w.scenario, approval: w.approval, source: file.source }, new Date(ports.now() * 1000)); }
        catch { /* the file is the hand-off; the event is the wake-up */ }
        out.decisions.push(path);
      }
      return { ok: true, outcome: 'ok' };
    },
    'dr-notify': async () => {
      if (!step) return { ok: true, outcome: 'ok' };
      const channel = ports.synthetic ? policy.telegram.testChannel : policy.telegram.channel;
      const failed: DrCard[] = [];
      for (const c of pending) {
        const r = await ports.send(c.text, channel);
        if (!r.sent) failed.push(c);
        out.cards.push({ kind: c.kind, sent: r.sent, ...(r.messageId ? { messageId: r.messageId } : {}), ...(r.why ? { why: r.why } : {}) });
      }
      pending = failed;
      // Card ids back into the decision files they announce (approval.card_id).
      const decisionCard = out.cards.find((c) => (c.kind === 'decision' || c.kind === 'start' || c.kind === 'return' || c.kind === 'recovered' || c.kind === 'cancelled') && c.messageId);
      if (decisionCard) for (const path of out.decisions) {
        try { const f = JSON.parse(readFileSync(path, 'utf8')) as DrDecisionFile; f.approval.card_id = `tg:${channel}:${decisionCard.messageId}`; writeJsonAtomic(path, f); } catch { /* fail-soft */ }
      }
      return { ok: true, outcome: 'ok' };
    },
    'dr-record': async () => {
      if (!step || !obs) return { ok: false, outcome: 'fail', error: 'no step' };
      const unsent = pending.slice(-policy.telegram.unsentMax); // bounded: a dead Telegram never grows the state file without end
      writeJsonAtomic(join(ports.stateDir, 'state.json'), unsent.length ? { ...step.next, unsent } : step.next);
      mkdirSync(ports.stateDir, { recursive: true });
      appendFileSync(join(ports.stateDir, 'ledger.jsonl'), `${JSON.stringify({ at: kst(obs.at).full, source: ports.synthetic ? 'synthetic' : 'live', runner: out.runner,
        obs, hq: step.hq, standby: step.standby, action: step.action, reason: step.reason, incident: out.incident, decisions: out.decisions, cards: out.cards })}\n`);
      return { ok: true, outcome: 'ok' };
    },
  };
}

interface GraphYaml { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; kind: string; recipe: string; decision?: { rules?: { when: string; choice: string }[]; default_choice?: string } }[]; edges: { from: string; map: Record<string, string> }[] }

/** The same YAML, walked without the full runner (the control host keeps a lean checkout). Supports `<field> == true|false|<word>` rules only. */
async function walkGraph(path: string, handlers: Record<string, Handler>): Promise<string> {
  const { readGraphFile } = await import('../graph-v2/graph-document.js');
  const g = readGraphFile(path) as GraphYaml;
  let node = g.entry_node; let last: Record<string, unknown> = {};
  for (let guard = 0; guard < 32; guard += 1) {
    if (g.terminal_nodes.includes(node)) return node === 'done' ? 'done' : 'failed';
    const n = g.nodes.find((x) => x.node_id === node);
    if (!n) return 'failed';
    let outcome: string;
    if (n.kind === 'decision') {
      const hit = (n.decision?.rules ?? []).find((r) => { const m = /^(\w+) == (\S+)$/.exec(r.when); return !!m && String(last[m[1]!]) === m[2]; });
      outcome = hit?.choice ?? n.decision?.default_choice ?? 'failed';
    } else {
      const h = handlers[n.recipe.replace(/^handler:/, '')];
      if (!h) return 'failed';
      const r = await h({});
      outcome = r.outcome; if (r.result && typeof r.result === 'object') last = r.result as Record<string, unknown>;
    }
    const next = g.edges.find((e) => e.from === node)?.map[outcome];
    if (!next) return 'failed';
    node = next;
  }
  return 'failed';
}

/** One ladder tick through graphs/hq/dr-detect-decide.yaml. The full graph runner when it loads; the lean walker otherwise (observable). */
export async function runDrLadderTick(ports: DrTickPorts, policy: DrLadderPolicy, opts: { graphPath?: string; runsRoot?: string; walkerOnly?: boolean } = {}): Promise<DrTickResult> {
  mkdirSync(ports.stateDir, { recursive: true });
  const lock = await acquireLockAsync(join(ports.stateDir, 'tick.lock'), { breakDeadHolder: true });
  try {
  const out: DrTickResult = { status: 'unknown', runner: 'graph', action: '', reason: '', hq: 'unknown', standby: 'unknown', cards: [], decisions: [], incident: null };
  const handlers = drLadderHandlers(ports, policy, out);
  const graph = opts.graphPath ?? DR_LADDER_GRAPH;
  let runGraph: typeof import('../graph-runner/runner.js').runGraph | undefined;
  if (!opts.walkerOnly) { try { runGraph = (await import('../graph-runner/runner.js')).runGraph; } catch { runGraph = undefined; } }
  if (runGraph) {
    const root = opts.runsRoot ?? join(ports.stateDir, 'runs');
    const state = await runGraph(graph, { quiet: true, input: { ask: 'hq dr ladder tick' },
      deps: { root, inProcessHandlers: handlers } } as Parameters<typeof runGraph>[1]);
    out.status = state.status;
    pruneRuns(root, 288);
  } else {
    out.runner = 'walker';
    out.status = await walkGraph(graph, handlers);
  }
  return out;
  } finally { lock.release(); }
}

function pruneRuns(root: string, keep: number): void {
  try {
    const dirs = readdirSync(root).sort();
    for (const d of dirs.slice(0, Math.max(0, dirs.length - keep))) rmSync(join(root, d), { recursive: true, force: true });
  } catch { /* nothing to prune */ }
}

// ── synthetic scenes (대표 «지금은 합성 이벤트로 트리거») ───────────────────────────────────────────────────────────────────

export type SynthWord = 'up' | 'down' | 'degraded' | 'partition';
export interface SyntheticScene {
  scenario?: string; holder: string; standby: string; generation?: number;
  /** A timeline (minutes from the first tick) — or `probes` repeated every tick for `minutes`. */
  ticks?: { at_min: number; hq: SynthWord; standby: SynthWord }[];
  probes?: Record<string, SynthWord>; minutes?: number;
}

/** Map a synthetic snapshot to an observation (the ladder sees exactly what the live probes would report). */
export function syntheticObservation(scene: SyntheticScene, at: number, hq: SynthWord, standby: SynthWord): DrObservation {
  const hqUp = hq === 'up'; const hqDeg = hq === 'degraded';
  return {
    at, self: { tailnet: true },
    lease: { holder: scene.holder, generation: scene.generation ?? 1, renewAgeSec: hqUp || hqDeg ? 60 : 3600 },
    hq: { host: scene.holder, health: hqUp, ping: hqUp || hqDeg },
    standby: { host: scene.standby, ping: standby === 'up' || standby === 'partition', viewAgeSec: standby === 'up' || standby === 'partition' ? 60 : null,
      viewsHqReachable: standby === 'partition' ? true : standby === 'up' ? hqUp || hqDeg : null },
  };
}

export function sceneTimeline(scene: SyntheticScene, tickSec: number): { at_min: number; hq: SynthWord; standby: SynthWord }[] {
  if (scene.ticks?.length) return scene.ticks;
  const pr = scene.probes ?? {};
  const hq = pr[scene.holder] ?? 'down'; const sb = pr[scene.standby] ?? 'up';
  const n = Math.ceil(((scene.minutes ?? 70) * 60) / tickSec);
  return Array.from({ length: n + 1 }, (_, i) => ({ at_min: (i * tickSec) / 60, hq, standby: sb }));
}

/** Run a whole scene on a virtual clock through the real graph — fresh state dir, every card ⊕ decision of the scene. */
export async function runSyntheticScene(scene: SyntheticScene, policy: DrLadderPolicy, o: {
  stateDir: string; decisionsDir: string; eventLedger: string; controlHost: string; startAt: number;
  send: DrTickPorts['send']; hold?: () => boolean; walkerOnly?: boolean; graphPath?: string;
}): Promise<DrTickResult[]> {
  const results: DrTickResult[] = [];
  for (const t of sceneTimeline(scene, policy.tickSec)) {
    const at = o.startAt + Math.round(t.at_min * 60);
    const ports: DrTickPorts = { now: () => at, observe: () => syntheticObservation(scene, at, t.hq, t.standby), send: o.send, holdExists: o.hold ?? (() => false),
      stateDir: o.stateDir, decisionsDir: o.decisionsDir, eventLedger: o.eventLedger, controlHost: o.controlHost, synthetic: true };
    results.push(await runDrLadderTick(ports, policy, { ...(o.walkerOnly ? { walkerOnly: true } : {}), ...(o.graphPath ? { graphPath: o.graphPath } : {}) }));
  }
  return results;
}

// ── entry (control host cron · lean: `bun src/hq/dr-ladder.ts --config-dir <dir> [--synthetic <scene.json>] [--send]`) ──

function arg(argv: string[], name: string): string | undefined { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

export async function drLadderMain(argv: string[]): Promise<number> {
  const policy = loadDrLadderPolicy(arg(argv, '--policy') ?? DR_LADDER_POLICY);
  const configDir = arg(argv, '--config-dir') ?? getElanousConfigDir();
  let cfg: { hq?: { hostName?: string; standby?: string } } = {};
  try { cfg = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')); } catch { cfg = {}; }
  const controlHost = cfg.hq?.hostName ?? 'control';
  const standby = arg(argv, '--standby') ?? cfg.hq?.standby ?? '';
  const send = argv.includes('--no-send') ? (async () => ({ sent: false, why: '--no-send' })) : telegramSender(configDir);
  const synthetic = arg(argv, '--synthetic');
  const walkerOnly = argv.includes('--walker');
  if (synthetic) {
    const scene = JSON.parse(readFileSync(synthetic, 'utf8')) as SyntheticScene;
    const runId = `${(scene.scenario ?? 'scene').replace(/[^\w-]/g, '')}-${kst(Math.floor(Date.now() / 1000)).compact}`;
    const base = homePath(arg(argv, '--sim-root') ?? join(policy.paths.stateDir, 'synthetic'));
    const results = await runSyntheticScene(scene, policy, {
      stateDir: join(base, runId), decisionsDir: arg(argv, '--decisions-dir') ?? join(base, runId, 'decisions'),
      eventLedger: join(base, runId, 'loops', 'trigger-events.jsonl'), controlHost, startAt: Math.floor(Date.now() / 1000), send, walkerOnly });
    const summary = results.filter((r) => r.cards.length || r.decisions.length).map((r) => ({ action: r.action, cards: r.cards.map((c) => `${c.kind}:${c.sent ? 'sent' : `not-sent(${c.why ?? ''})`}`), decisions: r.decisions }));
    console.log(JSON.stringify({ scene: scene.scenario ?? synthetic, runId, runner: results[0]?.runner, ticks: results.length, final: results.at(-1)?.action, steps: summary }, null, 1));
    return 0;
  }
  const ports: DrTickPorts = {
    now: () => Math.floor(Date.now() / 1000), observe: liveObserver(policy, { standby }), send,
    holdExists: () => existsSync(homePath(policy.paths.hold)), stateDir: homePath(policy.paths.stateDir),
    decisionsDir: arg(argv, '--decisions-dir') ?? homePath(policy.paths.decisionsDir), eventLedger: join(configDir, 'loops', 'trigger-events.jsonl'), controlHost, synthetic: false,
  };
  const r = await runDrLadderTick(ports, policy, { walkerOnly });
  console.log(`hq dr-ladder: ${r.action} · hq ${r.hq} · standby ${r.standby} · ${r.reason}${r.cards.length ? ` · cards ${r.cards.map((c) => `${c.kind}:${c.sent ? 'sent' : 'not-sent'}`).join(',')}` : ''}${r.decisions.length ? ` · ${r.decisions.join(',')}` : ''} · runner ${r.runner} ${r.status}`);
  return r.status === 'done' ? 0 : 1;
}

if (import.meta.main) drLadderMain(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`hq dr-ladder: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
