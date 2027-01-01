// TC owns the deadline. An owner's "done" is a pull receipt, never throughput evidence.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { listLiveTriggers, openTriggerRegistry } from '../../loops/trigger-registry.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { readJsonlTail } from '../../loop-agent/v3/loop-dump.js';
import { stageThroughputMetric } from '../bottleneck-doctor/index.js';
import { holds, loadElanLedgerPolicy, parsePredicate, readRx, rxRow, type RxRow } from '../elan-ledger/index.js';
import { appendLine } from '../elan-ledger/rx.js';
import { readRows } from '../op-phase/live.js';
import type { ProxyCardPort } from '../owner-body/index.js';
import { loadStageCapacity, readLatestTable } from '../stage-capacity/live.js';
import type { StageRow } from '../stage-capacity/index.js';
import type { OrganMailPort } from './coordinator-mail.js';
import { liveRelaunchPorts } from './rx-levers-bodies.js';
import { liveLevers } from './rx-levers-live.js';
import { loadAuthority, loadRxLeverPolicy } from './rx-sub-hook.js';

const MIN = 60_000;
const prefix = 'tc:conductor:';
const stageOf = (r: RxRow) => r.id.slice(prefix.length).split('@')[0]!;
const privileged = /surge|budget|security|crown|예산|보안/iu;

export interface ConductorTick {
  at: string; sample: string | null; stage: string | null; binding: string | null;
  measured: number | null; target: number | null; queued: string[];
  order: string | null; owner: string | null; due: string | null; door: string | null;
  measurementOrders: string[]; result: string; closed: string[]; escalated: string[];
  since: string | null; incident: string | null; blocked: Record<string, string>;
  front_red_stage_dwell_min: number | null; orders_closed_ratio: number | null;
  manual_op_interventions_per_day: number;
}

function doorFor(root: string, row: StageRow): string | null {
  // A starved review tick cannot consume a prescription until the registry wakes it.
  if (row.id === 'review') {
    const id = liveRelaunchPorts(root).loopIdOf(row.owner);
    if (id !== 'review-loop') return null;
    const db = openTriggerRegistry(root);
    try { return listLiveTriggers(db).find(t => t.graphId === `${id}-agent`)?.graphId ?? null; }
    finally { db.close(); }
  }
  const p = loadRxLeverPolicy();
  const rule = p.levers[row.owner]?.[`stage-${row.id}`];
  if (!rule?.lever || !p.families.includes('stage-capacity') || loadAuthority(p.organ, rule.authority)?.owner !== row.owner) return null;
  return liveLevers(row.owner, root)[rule.lever] ? rule.lever : null;
}

export function conductPipeline(root: string, file: string, now: Date, halt: boolean, mail: OrganMailPort, cards: ProxyCardPort): ConductorTick {
  const log = join(dirname(file), 'conductor.jsonl');
  mkdirSync(dirname(log), { recursive: true });
  return withFileLockSync(`${log}.lock`, () => {
    const at = now.toISOString(), ms = now.getTime();
    const prev = readJsonlTail<ConductorTick>(log, 64 * 1024).at(-1); // not-policy: bounded journal tail
    const policy = loadStageCapacity(undefined, undefined, root);
    const dueMin = Math.max(1, Math.min(policy.council.dueMin, policy.requests.dueMin));
    const table = readLatestTable(root, ms, Math.max(1, Math.min(dueMin, policy.council.tableMaxAgeMin)));
    const fresh = table?.schema === 'stage-capacity-desired@1' && Array.isArray(table.stages)
      && Date.parse(table.at) <= ms && (!prev?.sample || Date.parse(table.at) >= Date.parse(prev.sample)) ? table : null;
    // The shared table can be held for other readers. TC still takes the first measured red.
    const measured = fresh?.stages.filter(s => !!s.overload || (Number.isFinite(s.value) && Number.isFinite(s.target))) ?? [];
    const front = fresh?.verdict?.state === 'front' ? measured.find(s => s.id === fresh.verdict.front)
      : fresh?.verdict?.state === 'held' ? measured.find(s => s.red) ?? measured.find(s => s.below) : null;
    const gaps = fresh?.stages.filter(s => (s.id === 'supply' || s.id === 'hands') && s.value === null) ?? [];
    const since = front ? (prev?.stage === front.id ? prev.since : null) ?? at : null;
    // Losing a sample or moving downstream is not recovery. Retire a hold only on measured recovery.
    const blocked = { ...prev?.blocked };
    for (const s of fresh?.stages ?? []) {
      if (Number.isFinite(s.value)) delete blocked[`measure:${s.id}`];
      if (s.red === false && s.value !== null && s.target !== null && s.value >= s.target) delete blocked[s.id];
    }
    const tick: ConductorTick = {
      at, sample: fresh?.at ?? prev?.sample ?? null, stage: front?.id ?? null, binding: front?.overload ? 'pregate_overload' : front ? stageThroughputMetric(front.id) : null,
      measured: front?.overload || (front?.value ?? null), target: front?.overload ? 0 : front?.target ?? null, owner: front?.owner ?? null,
      queued: fresh?.stages.filter(s => s.red && s.id !== front?.id).map(s => s.id) ?? [],
      order: null, due: null, door: null, since, incident: null, blocked, measurementOrders: [], closed: [], escalated: [],
      result: halt ? 'halted' : !fresh ? 'stale-or-missing' : fresh.verdict?.state ?? 'unmeasured',
      front_red_stage_dwell_min: since ? (ms - Date.parse(since)) / MIN : fresh?.verdict?.state === 'clear' ? 0 : null,
      orders_closed_ratio: null,
      manual_op_interventions_per_day: readRows(root).filter(r => r.type === 'desired' && r.by === 'OP' && !r.delegated
        && r.at.slice(0, 10) === at.slice(0, 10) && Date.parse(r.at) <= ms).length,
    };
    const card = (key: string, body: string) => {
      if (!cards.card('OP', 'TC', body, key)) throw new Error(`OP card pending for ${key}`);
    };
    const show = (r: RxRow) => Object.assign(tick, { order: r.id, due: r.due, door: r.door });
    const orders = () => readRx(file).filter(r => r.id.startsWith(prefix));
    const save = (r: RxRow) => appendLine(file, { ...r, organ: 'tc', owner: r.actor });
    try {
      if (!halt) withFileLockSync(`${file}.lock`, () => {
        const prior = orders();
        for (const r of prior) {
          if (['verified', 'escalated', 'carded'].includes(r.status)) continue;
          const s = fresh?.stages.find(x => x.id === stageOf(r));
          const pred = parsePredicate(r.verify);
          const improved = s && pred && holds(pred, k => k === 'pregate_overload' ? s.overload ?? null : k === stageThroughputMetric(s.id) ? s.value : null);
          if (!improved && ms < Date.parse(r.due)) continue;
          if (!improved) card(r.id, `Escalate ${r.id} · ${r.door} due ${r.due} · ${r.verify} unmet (now ${s?.value ?? 'unknown'}). Choose the next lever.`);
          save({ ...r, at, status: improved ? 'verified' : 'escalated', why: improved ? `${r.verify} at ${s.value}` : 'OP card' });
          if (!improved) blocked[pred?.op === 'measured' ? `measure:${stageOf(r)}` : stageOf(r)] = r.id;
          (improved ? tick.closed : tick.escalated).push(r.id);
          if (!front || (front.id === stageOf(r) && pred?.op !== 'measured')) {
            show(r);
            Object.assign(tick, { stage: stageOf(r), owner: r.actor, binding: r.kpi, measured: s?.value ?? null, target: s?.target ?? null });
            if (fresh) tick.result = improved ? 'closed' : 'escalated';
          }
        }
        if (!fresh) return;
        for (const gap of gaps) {
          const last = prior.filter(r => stageOf(r) === gap.id && parsePredicate(r.verify)?.op === 'measured').at(-1);
          const key = `measure:${gap.id}`;
          if (last && (!['verified', 'escalated', 'carded'].includes(last.status) || blocked[key] === last.id
            || Date.parse(fresh.at) <= Date.parse(last.at))) continue;
          const door = doorFor(root, gap);
          if (!door || privileged.test(door)) {
            const incident = `no-door:${key}:${gap.owner}`;
            if (blocked[key] !== incident) card(incident, `${incident} · restore the measurement door`);
            blocked[key] = incident;
            continue;
          }
          const binding = stageThroughputMetric(gap.id);
          const source = gap.id === 'supply' ? 'current roster readiness' : 'working hand census';
          const row = rxRow({ id: `${prefix}${gap.id}@${at}`, elan: 'TC', actor: gap.owner, door, kpi: binding,
            symptom: `Restore ${source} measurement: ${gap.why || 'missing or stale reading'}`,
            verify: `${binding} measured`, due: new Date(ms + dueMin * MIN).toISOString() }, now, loadElanLedgerPolicy());
          save(row);
          tick.measurementOrders.push(row.id);
          if (!front && !tick.order) {
            show(row);
            Object.assign(tick, { stage: gap.id, owner: row.actor, binding, target: gap.target, result: 'ordered' });
          }
        }
        if (!front || tick.order) return;
        const holdMs = (loadRxLeverPolicy().stop?.restMin ?? dueMin) * MIN;
        const latest = orders();
        const lastOf = (id: string) => latest.filter(r => stageOf(r) === id && parsePredicate(r.verify)?.op !== 'measured').at(-1);
        const heldBy = (id: string): RxRow | null => {
          const r = lastOf(id);
          if (!r || (r.status !== 'carded' && r.status !== 'escalated')) return null;
          const atMs = Date.parse(r.at);
          return Number.isFinite(atMs) && ms - atMs < holdMs ? r : null;
        };
        for (const s of fresh.stages) {
          const h = heldBy(s.id);
          if (h) blocked[s.id] = h.id;
          else if (blocked[s.id]?.startsWith(prefix)) delete blocked[s.id];
        }
        const target = (heldBy(front.id) || blocked[front.id])
          ? measured.find(s => s.red && !heldBy(s.id) && !blocked[s.id]) ?? front
          : front;
        if (target.id !== front.id) {
          Object.assign(tick, {
            stage: target.id,
            binding: target.overload ? 'pregate_overload' : stageThroughputMetric(target.id),
            measured: target.overload || (target.value ?? null),
            target: target.overload ? 0 : target.target ?? null,
            owner: target.owner,
            queued: fresh.stages.filter(s => s.red && s.id !== target.id).map(s => s.id),
          });
        }
        const last = lastOf(target.id);
        if (last && !['verified', 'escalated', 'carded'].includes(last.status)) {
          show(last);
          tick.result = 'pending';
          return;
        }
        if (last?.status === 'verified' && Date.parse(fresh.at) <= Date.parse(last.at)) { tick.result = 'awaiting-sample'; return; }
        const restricted = privileged.test(`${target.action} ${target.why}`);
        if (!restricted && last && blocked[target.id] === last.id) {
          show(last);
          tick.result = last.status === 'carded' ? 'held' : 'already-escalated';
          return;
        }
        const door = restricted ? null : doorFor(root, target);
        if (!door || privileged.test(door)) {
          tick.result = restricted || door ? 'approval-required' : 'no-door';
          tick.incident = `${tick.result}:${target.id}:${target.owner}`;
          if (blocked[target.id] === tick.incident) return;
          const body = `${tick.incident} · ${tick.binding} ${target.value}/${target.target} · ${target.action}`;
          card(`tc:${tick.incident}:${since}`, body);
          if (tick.result === 'approval-required') blocked[target.id] = tick.incident;
          return;
        }
        const binding = target.overload ? 'pregate_overload' : stageThroughputMetric(target.id);
        const row = rxRow({ id: `${prefix}${target.id}@${at}`, elan: 'TC', actor: target.owner, door, kpi: binding,
          symptom: target.overload ? target.why : `${target.id} ${target.value}/${target.target} · queue ${target.queue ?? '?'}`, verify: target.overload ? `${binding} < ${target.overload}` : `${binding} > ${target.value}`,
          due: new Date(ms + dueMin * MIN).toISOString() }, now, loadElanLedgerPolicy());
        save(row);
        show(row);
        tick.result = 'ordered';
        if (target.id === 'review') {
          const fire = liveRelaunchPorts(root).fire(door, row.id, now);
          save({ ...row, status: fire.ok ? 'done' : 'failed', why: fire.line });
          if (!fire.ok) tick.result = 'wake-failed';
        }
      }, { breakDeadHolder: true });
      const noDoorStage = tick.stage ? measured.find(s => s.id === tick.stage) ?? front : front;
      if (noDoorStage && tick.result === 'no-door' && tick.incident && blocked[noDoorStage.id] !== tick.incident) {
        const cell = `TC-NO-DOOR-${noDoorStage.id.toUpperCase()}-${noDoorStage.owner}`;
        const title = `Add a guarded ${noDoorStage.id} act door for ${noDoorStage.owner}`;
        if (!mail.fileGoal?.(cell, title, 'BRD', tick.incident, `${title}. ${noDoorStage.action}`, `TC can order ${noDoorStage.owner} and verify ${tick.binding} improves.`)) throw new Error(`BRD filing pending for ${cell}`);
        blocked[noDoorStage.id] = tick.incident;
      }
    } catch (e) { tick.result = `error: ${String(e)}`; tick.incident = null; }
    const all = orders();
    tick.orders_closed_ratio = all.length ? all.filter(r => r.status === 'verified').length / all.length : null;
    if (!fresh && prev) {
      tick.stage ??= prev.stage;
      tick.since = prev.since;
    }
    appendLine(log, tick);
    return tick;
  }, { breakDeadHolder: true });
}
