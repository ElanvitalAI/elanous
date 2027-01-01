import { fleetShare, shareBounds, shareKey, unreadQueues } from '../fleet-conductor/stage-share.js';
import { councilExecutes, propose, type Proposal } from '../council-acts/index.js';
import { costTick, type CostPorts } from './cost.js';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { acquireLockSync } from '../../storage/file-lock.js';
import { parseOwner, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { routeFlowFailure } from '../failure-inbox/index.js';
import { setOpsValue, unsetOpsValue } from '../ops-values/door.js';
import { rowLive, type OpsValueRow } from '../ops-values/index.js';
import { clampOpsNumber, opsNumber, policiesDir, resolveOpsValues } from '../ops-values/reader.js';
import { register } from './register.js';
import { MINUTE } from '../pipeline-council/index.js';
import type { StageId, StageRow } from '../stage-capacity/index.js';
import { loadStageCapacity, readLatestTable } from '../stage-capacity/live.js';
import { draftRows } from '../goal-contract/copied-rows.js';

type Rule = { key: string; step: number; floor: number; ceiling: number; cost: 'ledger' | 'money'; guard: StageId };
const policy: { failures: number; bar_h: number; stages: Record<StageId, Rule[]> } =
  parse(readFileSync(join(policiesDir(), 'flow-levers.yaml'), 'utf8'));
const threshold = clampFailures(policy.failures);
function clampFailures(n: number) {
  if (!Number.isSafeInteger(n)) throw Error('Invalid flow failure threshold');
  return Math.max(1, n);
}
type Trial = {
  stage: StageId; owner: string; pattern: string; lever: Rule; rev: number; prior?: OpsValueRow;
  at: number; checkAt: number; untilMs: number; from: number; to: number; expected: 'running' | 'value';
  baseline: number; guard: number; numbers: string;
};
type Memory = {
  pending?: Trial; binding?: StageId; since: number; kept: number; checked: number;
  knowhow: Record<string, string>; misses: Partial<Record<StageId, string[]>>;
  handoff?: Trial;
};
/** The operating values the council may move for a stage. */
export const stageKeys = (stage: string): string[] => (policy.stages[stage as StageId] ?? []).map(l => l.key);
/** The steps a trial set back in the last `bar_h` hours, whichever stage asked for them: a value is one value for the whole line. One that was
 *  never measured says nothing and may be tried again. */
export function revertedSteps(root: string, now: number): { key: string; to: number; why: string }[] {
  const path = join(root, 'flow-council', 'lever-decisions.jsonl');
  if (!existsSync(path)) return [];
  type Reverted = { action?: string; now: number; stage: string; lever: Rule; from: number; to: number; baseline: number; observed?: number | null };
  return readFileSync(path, 'utf8').split('\n').flatMap(l => { try { return l ? [JSON.parse(l) as Reverted] : []; } catch { return []; } })
    .filter(d => d.action === 'revert' && d.observed != null && now - d.now < policy.bar_h * 60 * MINUTE)
    .map(d => ({ key: d.lever.key, to: d.to, why: `${d.from} → ${d.to} (${d.stage}) was set back on ${new Date(d.now).toISOString()}: ${d.baseline}/h before, ${d.observed}/h after` }));
}
export { register };
async function affordable(key: string, to: number, root: string, now: number) {
  if (key === 'burst-actuators.yaml#hand_pool.max_hands') {
    const { liveHandCostPerHour, liveHandPoolScalePolicy } = await import('../hand-pool-scale/live.js');
    return to * await liveHandCostPerHour() * 24 <= liveHandPoolScalePolicy(undefined, root).budgetUsdPerDay;
  }
  if (key !== 'guardian-spot-workers/fleet.yaml#scale_up.step_max') return false;
  const { loadFleet, loadSpotPolicy, paceUsd, budgetUsd } = await import('../../res-graphs/spot-workers.js');
  const { resRoot } = await import('../../res-graphs/burst.js');
  const { seatStateRoot } = await import('../../seat/seat-identity.js');
  const dir = resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
  const facts = JSON.parse(readFileSync(join(dir, 'spot-workers/facts.json'), 'utf8'));
  const spot = loadSpotPolicy(undefined, root), age = now - Date.parse(facts.at);
  const pace = paceUsd(facts, loadFleet(dir));
  return age >= 0 && age <= spot.launchWhen.maxFactAgeMin * MINUTE && pace != null && pace >= 0 && pace < budgetUsd(spot);
}
function hasRoom(row?: StageRow) {
  if (!row) return true;
  if (row.room == null) return row.starved || row.red === false && row.below === false;
  // Pregate reports free slots. Other lanes report their total cap.
  return row.room > (row.id === 'pregate' ? 0 : row.running ?? 0);
}
export async function tune(root: string, now: number, period: number, add = register, io?: CostPorts,
  /** The hourly council names the stage and the keys it may not use again. `stage: null` = settle the running trial and do nothing else. */
  led?: { stage: StageId | null; barred?: ReadonlySet<string> }) {
  const dir = join(root, 'flow-council'), path = join(dir, 'recipes.json');
  // While the councils may not act this is the same decision with its doors closed: the value it would set is kept and nothing is written.
  const acting = councilExecutes(root, now), proposals: Proposal[] = [];
  if (!acting && led?.stage === null) return { status: 'clear' };
  const set: typeof setOpsValue = acting ? setOpsValue : async () => ({ ok: true, rev: 0 }) as Awaited<ReturnType<typeof setOpsValue>>;
  const unset: typeof unsetOpsValue = acting ? unsetOpsValue : async () => ({ ok: true }) as Awaited<ReturnType<typeof unsetOpsValue>>;
  const release = acquireLockSync(path + '.lock', { breakDeadHolder: true });
  try {
    const s: Memory = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8'))
      : { since: now, kept: 0, checked: 0, knowhow: {}, misses: {} };
    const save = () => {
      if (!acting) return;
      writeFileSync(path + '.tmp', JSON.stringify(s));
      renameSync(path + '.tmp', path);
    };
    const log = (action: string, data: object) => {
      if (acting) appendFileSync(join(dir, 'lever-decisions.jsonl'), JSON.stringify({ action, now, by: 'TC', ...data }) + '\n');
    };
    /** The hourly council writes the proposal of its own stage itself. */
    const would = (stage: string, action: string, expected: string, checkAt: number) => {
      const seen = readLatestTable(root, now, 24 * 60)?.stages.find(r => r.id === stage);
      if (!led) proposals.push({ council: 'flow', at: new Date(now).toISOString(), stage, seen: { value: seen?.value, target: seen?.target, queue: seen?.queue },
        cause: seen?.why ?? 'No stage holds the rest back', action, expected, checkAt: new Date(checkAt).toISOString() });
    };
    const escalate = () => {
      const t = s.handoff!;
      const id = 'FLOW-REPAIR-' + t.stage.toUpperCase() + '-' + t.at;
      const proof = { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } as const;
      const doneCriterion = 'Replay the stalled ' + t.stage + ' stage and show higher throughput without guard regression.';
      const cell: ChecklistAddInput & { owner: string } = { id, owner: t.owner, doneCriterion,
        contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
          core: [{ id: 'C1', claim: doneCriterion, security4: 'unknown', proof }],
          edges: [{ id: 'E1', case: draftRows(`the ${t.stage} stage stalls: ${t.numbers}`).edge, expect: 'pinned', proof }],
          universe: [{ id: 'U1', universe: 'test', event: 'Inject stalled ' + t.stage + ' measurements', proof }] },
        title: 'Repair persistent ' + t.stage + ' bottleneck', priority: 'P0' as const,
        body: JSON.stringify({ stageOwner: t.owner, evidence: t.numbers, failed: s.misses[t.stage] }),
        origin: { by: 'generator', generator: 'flow-council', purpose: 'work' } as const };
      // Some liaison roles lack a checklist seat. TC sponsors their cell and routes the inbox to the actual owner.
      let owner = t.owner;
      try { parseOwner(owner); } catch { owner = 'TC'; }
      if (!acting) return void would(t.stage, `Repair cell ${id} for ${owner}`, doneCriterion, now + period);
      add(root, { ...cell, owner });
      routeFlowFailure(root, now, cell);
      log('structural', cell);
      delete s.handoff;
      save();
    };
    const settle = led?.stage === null;
    if (settle && !s.pending) return { status: 'clear' };
    if (s.handoff && !settle) escalate();
    const table = readLatestTable(root, now, loadStageCapacity(undefined, undefined, root).council.tableMaxAgeMin);
    if (!table || Date.parse(table.at) > now) return { status: 'unmeasured', cost: settle ? undefined : costTick(root,now,period,[],undefined,io,acting) };
    if (!settle) {
    const unread = unreadQueues(table);
    if (unread.length) {
      // The share this council set earlier rests on queues it can no longer read: take it back. Another's value stays. A refused take-back
      // is tried again at the next tick, because the row is still live then.
      const own = resolveOpsValues(root).rows.find(r => r.key === shareKey);
      const undone = own?.by === 'TC' && rowLive(own, now) ? await unset(shareKey, 'TC', `Queue not read: ${unread.join(', ')}`, { stateRoot: root, now: new Date(now) }) : undefined;
      log('fleet-share', { share: null, unread, ...(undone ? { rev: undone.rev, error: undone.error } : {}) });
    } else {
    const share = fleetShare(table, shareBounds(root));
    would(table.verdict.front ?? 'none', `${shareKey} = ${JSON.stringify(share)}`, 'The front stage is no longer red', now + period);
    const published = await set({ key: shareKey, value: share, by: 'TC', untilMs: now + period,
      why: `Stage table ${table.at}, front ${table.verdict.front ?? 'none'}` }, { stateRoot: root, now: new Date(now) });
    log('fleet-share', { share, rev: published.rev, error: published.error, front: table.verdict.front });
    }
    }
    const rows = table.stages, row = (id: StageId) => rows.find(r => r.id === id);
    const land = row('land'), gate = row('pregate'), impl = row('impl');
    const idle = impl?.value === 0 && (impl.queue ?? 0) > 0 && (gate?.room ?? 0) > 0 && gate?.queue === 0;
    const binding = led ? rows.find(r => r.id === led.stage && r.red) : rows.find((r,i) => (r.red || r.id === 'impl' && idle) && hasRoom(rows[i+1]));
    const value = settle ? undefined : costTick(root,now,period,rows,binding,io,acting);
    if (!settle && s.binding !== binding?.id) {
      s.binding = binding?.id;
      s.since = now;
    }
    if (!settle) for (const r of rows) if (r.red === false && !(idle && r.id === 'impl')) delete s.misses[r.id];
    const kpi = (status: string) => {
      save();
      return { status, cost:value, stage: s.binding, dwellMin: binding ? (now-s.since)/MINUTE : 0,
        successRatio: s.checked ? s.kept/s.checked : null, landedPerHour: land?.value, target: land?.target, checkAt: s.pending?.checkAt,
        ...(s.pending ? { key: s.pending.lever.key, from: s.pending.from, to: s.pending.to } : {}) };
    };
    const deps = { stateRoot: root, now: new Date(now) };
    const current = (key: string) => resolveOpsValues(root).rows.find(r => r.key === key);
    const t = s.pending;
    if (t) {
      const { stage, lever, prior, rev, expected } = t;
      const key = lever.key, observed = row(stage)?.[expected], guard = row(lever.guard)?.value;
      if (current(key)?.rev !== rev) {
        delete s.pending;
        log('superseded', { stage, key, rev });
        return kpi('superseded');
      }
      const expired = now >= t.untilMs;
      if (!expired && (Date.parse(table.at) < t.checkAt || observed == null || guard == null)) return kpi('waiting');
      const keep = !expired && observed! > t.baseline && guard! >= t.guard
        && (lever.cost === 'ledger' || await affordable(key, t.to, root, now).catch(() => false));
      const why = JSON.stringify({ stage, observed, guard, baseline: t.baseline, checkAt: t.checkAt, keep });
      const cas = { ...deps, expectedKeyRev: rev };
      would(stage, keep ? `Keep ${key} = ${t.to}` : `Set ${key} back`, `value above ${t.baseline}`, now + period);
      const result = keep ? await set({ key, value: t.to, by: 'TC', why }, cas)
        : prior && rowLive(prior, now) ? await set({ key, value: prior.value, by: 'TC', why,
          untilMs: prior.until ? Date.parse(prior.until) : null }, cas) : await unset(key, 'TC', why, cas);
      if (!result.ok) throw Error(result.error);
      delete s.pending;
      log(keep ? 'keep' : 'revert', { ...t, observed, guardAfter: guard, expired });
      // A trial whose time ran out unread says nothing. One that was read and did not better the number failed, late or not.
      if (expired && (observed == null || observed > t.baseline)) return kpi('expired');
      s.checked++;
      if (keep) {
        s.kept++;
        s.knowhow[t.pattern] = key;
        delete s.misses[stage];
        return kpi('kept');
      }
      const misses = s.misses[stage] ??= [];
      misses.push(key);
      if (misses.length >= threshold) {
        s.handoff = t;
        save();
        if (!settle) escalate(); // the next flow tick opens the repair cell
        return kpi('structural');
      }
      save();
    }
    if (settle) return kpi('reverted');
    if (!binding) return kpi('clear');
    const stage = binding.id, misses = s.misses[stage] ?? [];
    if (misses.length >= threshold) return kpi('structural');
    const pattern = stage + (stage === 'impl' && idle ? ':idle-pregate' : ':red');
    const expected = stage === 'impl' ? 'running' : 'value', baseline = binding[expected];
    if (baseline == null) return kpi('unmeasured');
    const checkAt = now + opsNumber('flow-council.yaml#lever_check_min', root)*MINUTE;
    // Keep the trial live across cron skew, even when the check window is shorter than one meeting.
    const untilMs = checkAt + period * 2;
    if (value?.action === 'placed' && (stage === 'impl' || stage === 'hands')) return kpi('assigned');
    const reverted = revertedSteps(root, now);
    const rank = (r: Rule) => misses.includes(r.key) ? 1 + misses.lastIndexOf(r.key) : r.key === s.knowhow[pattern] ? -1 : 0;
    for (const lever of [...policy.stages[stage]].sort((a,b) => Number(a.cost==='money')-Number(b.cost==='money') || rank(a)-rank(b))) {
      const { key, step, floor, ceiling, cost } = lever;
      if (led?.barred?.has(key)) continue;
      if (value && (cost === 'money' || key.includes('capacity.ask')) &&
        (value.impl.length || (binding.queue ?? 0) <= 0 || key.startsWith('guardian-spot-workers/') && value.budgetHold)) {
        log('cost-hold',{stage,key,idle:value.impl,queue:binding.queue});
        continue;
      }
      const guard = row(lever.guard)?.value;
      if (guard == null || !Number.isFinite(step) || floor > ceiling) continue;
      const old = current(key), prior = old && rowLive(old, now) ? old : undefined;
      if (prior?.until) continue;
      // A lever whose value left the policy file (12-29 05:55) ended the whole meeting as failed: it is named and the next lever is tried.
      let from: number;
      try { from = opsNumber(key, root); } catch (error) { log('no-value', { stage, key, error: String(error).slice(0, 200) }); continue; }
      const to = clampOpsNumber(key, Math.max(floor, Math.min(ceiling, from + step)));
      if (reverted.some(r => r.key === key && r.to === to)) { log('barred', { stage, key, to }); continue; }
      if ((to-from)*step <= 0 || Math.abs(to-from) > Math.abs(step)+Number.EPSILON) continue;
      if (cost !== 'ledger' && !await affordable(key, to, root, now).catch(() => false)) {
        log('budget-hold', { stage, key });
        continue;
      }
      const numbers = JSON.stringify({ stage, queue: binding.queue, running: binding.running, value: binding.value,
        downstream: rows[rows.indexOf(binding)+1]?.room, guard, expected, checkAt });
      if (!acting) {
        would(stage, `${key} ${from} -> ${to}`, `${expected} above ${baseline}`, checkAt);
        return { ...kpi('proposed'), key, from, to };
      }
      const out = await setOpsValue({ key, value: to, expected: from, by: 'TC', why: numbers, untilMs }, {
        ...deps, expectedKeyRev: old?.rev ?? 0, beforeSetCommit(rev) {
          s.pending = { stage, owner: binding.owner, pattern, lever, rev, prior, at: now, checkAt, untilMs,
            from, to, expected, baseline, guard, numbers };
          save();
        },
      });
      if (!out.ok) { log('refused', { stage, key, error: out.error }); continue; }
      log('apply', s.pending!);
      return kpi('applied');
    }
    return kpi('bounded');
  } finally { if (!acting) propose(root, proposals); release(); }
}
