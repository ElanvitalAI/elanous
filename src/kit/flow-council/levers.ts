import { fleetShare, shareKey } from '../fleet-conductor/stage-share.js';
import { costTick, type CostPorts } from './cost.js';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { acquireLockSync } from '../../storage/file-lock.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { addItem, listChecklist, parseOwner, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../release-loop/working-version.js';
import { routeFlowFailure } from '../failure-inbox/index.js';
import { setOpsValue, unsetOpsValue } from '../ops-values/door.js';
import { rowLive, type OpsValueRow } from '../ops-values/index.js';
import { clampOpsNumber, opsNumber, policiesDir, resolveOpsValues } from '../ops-values/reader.js';
import { MINUTE } from '../pipeline-council/index.js';
import type { StageId, StageRow } from '../stage-capacity/index.js';
import { loadStageCapacity, readLatestTable } from '../stage-capacity/live.js';

type Rule = { key: string; step: number; floor: number; ceiling: number; cost: 'ledger' | 'money'; guard: StageId };
const policy: { failures: number; stages: Record<StageId, Rule[]> } =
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
function register(root: string, cell: ChecklistAddInput) {
  if (root !== elanousStateRoot()) throw Error('Flow board instance mismatch');
  const version = liveWorkingVersion().version;
  if (!listChecklist(version).items.some(i => i.id === cell.id)) addItem(version, cell);
}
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
export async function tune(root: string, now: number, period: number, add = register, io?: CostPorts) {
  const dir = join(root, 'flow-council'), path = join(dir, 'recipes.json');
  const release = acquireLockSync(path + '.lock', { breakDeadHolder: true });
  try {
    const s: Memory = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8'))
      : { since: now, kept: 0, checked: 0, knowhow: {}, misses: {} };
    const save = () => {
      writeFileSync(path + '.tmp', JSON.stringify(s));
      renameSync(path + '.tmp', path);
    };
    const log = (action: string, data: object) =>
      appendFileSync(join(dir, 'lever-decisions.jsonl'), JSON.stringify({ action, now, by: 'TC', ...data }) + '\n');
    const escalate = () => {
      const t = s.handoff!;
      const id = 'FLOW-REPAIR-' + t.stage.toUpperCase() + '-' + t.at;
      const proof = { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } as const;
      const doneCriterion = 'Replay the stalled ' + t.stage + ' stage and show higher throughput without guard regression.';
      const cell: ChecklistAddInput & { owner: string } = { id, owner: t.owner, doneCriterion,
        contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
          core: [{ id: 'C1', claim: doneCriterion, security4: 'unknown', proof }],
          edges: [{ id: 'E1', case: 'Repair disabled leaves the bottleneck unresolved', expect: 'pinned', proof }],
          universe: [{ id: 'U1', universe: 'test', event: 'Inject stalled ' + t.stage + ' measurements', proof }] },
        title: 'Repair persistent ' + t.stage + ' bottleneck', priority: 'P0' as const,
        body: JSON.stringify({ stageOwner: t.owner, evidence: t.numbers, failed: s.misses[t.stage] }),
        origin: { by: 'generator', generator: 'flow-council', purpose: 'work' } as const };
      // Some liaison roles lack a checklist seat. TC sponsors their cell and routes the inbox to the actual owner.
      let owner = t.owner;
      try { parseOwner(owner); } catch { owner = 'TC'; }
      add(root, { ...cell, owner });
      routeFlowFailure(root, now, cell);
      log('structural', cell);
      delete s.handoff;
      save();
    };
    if (s.handoff) escalate();
    const table = readLatestTable(root, now, loadStageCapacity(undefined, undefined, root).council.tableMaxAgeMin);
    if (!table || Date.parse(table.at) > now) return { status: 'unmeasured', cost: costTick(root,now,period,[],undefined,io) };
    const share = fleetShare(table);
    const published = await setOpsValue({ key: shareKey, value: share, by: 'TC', untilMs: now + period,
      why: `Stage table ${table.at}, front ${table.verdict.front ?? 'none'}` }, { stateRoot: root, now: new Date(now) });
    log('fleet-share', { share, rev: published.rev, error: published.error, front: table.verdict.front });
    const rows = table.stages, row = (id: StageId) => rows.find(r => r.id === id);
    const land = row('land'), gate = row('pregate'), impl = row('impl');
    const idle = impl?.value === 0 && (impl.queue ?? 0) > 0 && (gate?.room ?? 0) > 0 && gate?.queue === 0;
    const binding = rows.find((r,i) => (r.red || r.id === 'impl' && idle) && hasRoom(rows[i+1]));
    const value = costTick(root,now,period,rows,binding,io);
    if (s.binding !== binding?.id) {
      s.binding = binding?.id;
      s.since = now;
    }
    for (const r of rows) if (r.red === false && !(idle && r.id === 'impl')) delete s.misses[r.id];
    const kpi = (status: string) => {
      save();
      return { status, cost:value, stage: s.binding, dwellMin: binding ? (now-s.since)/MINUTE : 0,
        successRatio: s.checked ? s.kept/s.checked : null, landedPerHour: land?.value, target: land?.target, checkAt: s.pending?.checkAt };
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
      const result = keep ? await setOpsValue({ key, value: t.to, by: 'TC', why }, cas)
        : prior && rowLive(prior, now) ? await setOpsValue({ key, value: prior.value, by: 'TC', why,
          untilMs: prior.until ? Date.parse(prior.until) : null }, cas) : await unsetOpsValue(key, 'TC', why, cas);
      if (!result.ok) throw Error(result.error);
      delete s.pending;
      log(keep ? 'keep' : 'revert', { ...t, observed, guardAfter: guard, expired });
      if (expired) return kpi('expired');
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
        escalate();
        return kpi('structural');
      }
      save();
    }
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
    const rank = (r: Rule) => misses.includes(r.key) ? 1 + misses.lastIndexOf(r.key) : r.key === s.knowhow[pattern] ? -1 : 0;
    for (const lever of [...policy.stages[stage]].sort((a,b) => Number(a.cost==='money')-Number(b.cost==='money') || rank(a)-rank(b))) {
      const { key, step, floor, ceiling, cost } = lever;
      if (value && (cost === 'money' || key.includes('capacity.ask')) &&
        (value.impl.length || (binding.queue ?? 0) <= 0 || key.startsWith('guardian-spot-workers/') && value.budgetHold)) {
        log('cost-hold',{stage,key,idle:value.impl,queue:binding.queue});
        continue;
      }
      const guard = row(lever.guard)?.value;
      if (guard == null || !Number.isFinite(step) || floor > ceiling) continue;
      const old = current(key), prior = old && rowLive(old, now) ? old : undefined;
      if (prior?.until) continue;
      const from = opsNumber(key, root);
      const to = clampOpsNumber(key, Math.max(floor, Math.min(ceiling, from + step)));
      if ((to-from)*step <= 0 || Math.abs(to-from) > Math.abs(step)+Number.EPSILON) continue;
      if (cost !== 'ledger' && !await affordable(key, to, root, now).catch(() => false)) {
        log('budget-hold', { stage, key });
        continue;
      }
      const numbers = JSON.stringify({ stage, queue: binding.queue, running: binding.running, value: binding.value,
        downstream: rows[rows.indexOf(binding)+1]?.room, guard, expected, checkAt });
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
  } finally { release(); }
}
