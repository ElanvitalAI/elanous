// PIPELINE CAPACITY COUNCIL — the cmd node of graphs/triggers/capacity-council.yaml (recipe capacity-council-node · one operation per node).
// 대표 12-18 13:0x «2시간마다 회의해서 간격이 문제면 누군가 파이프라인별 용량을 보고 있어야» — the same shape as the release planning council
// (내부 문서 `SUPPLY-PLANNING` §3): a shared-ledger agenda (stage table · front red · organ KPIs · capacity requests) · attendees
// resolved from liaison-map (stage-capacity.yaml council) · output = ledger rows, never mail:
//   gather  — the meeting is due (last minutes older than every_min − slack) · the table (the doctor's latest ≤ table_max_age_min, else
//             measured now with the doctor's last observation as the base readings)
//   act     — council minutes → one Rx row per red stage · breached organ KPI · capacity request (cause · action · owner · due = next
//             meeting) in the TC organ ledger (resource requests: the guardian ledger) · verify = probe:file on latest.json `met`
//   minutes — <stateRoot>/stage-capacity/council/minutes.jsonl ⊕ last-tick.json (agenda · attendees · rows opened)
//   (gather also touches checked.json every tick — the trigger goal · a skipped window is done, not missed)
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { appendRxOnce, loadElanLedgerPolicy, rxPath, rxRow } from '../elan-ledger/index.js';
import { convergeSnapshotPath } from '../hand-spawn/converge-tick.js';
import { councilExecutes, propose } from '../council-acts/index.js';
import type { BrainHealth } from '../hand-spawn/spawn-health.js';
import { councilMinutes, tableLine, type MinutesRow, type StageCapacityPolicy, type StageTable } from './index.js';
import { liaisonOwner, meterBase, loadStageCapacity, readLatestTable, stageCapacityHome, stageCapacityTick, type DoctorBase } from './live.js';
import { liveOutput } from './output.js';
import { failureOpenKpi } from '../failure-inbox/numbers.js';

const MIN = 60_000; // not-policy: unit conversion

export interface CouncilContext {
  nodeInput: { operation: string };
  input?: { vars?: { stateRoot?: string } };
  outputs: Record<string, Record<string, unknown> | undefined>;
}
export interface CouncilIo {
  output?: DoctorBase['output'];
  now(): number;
  landTarget(): number;
  /** the doctor's last observation metrics (the base readings when the table must be measured here) */
  doctorBase(root: string): DoctorBase;
}

export const councilHomeOf = (root: string) => join(stageCapacityHome(root), 'council');

function lastMeetingAt(root: string): number | null {
  try { return Date.parse((JSON.parse(readFileSync(join(councilHomeOf(root), 'last-tick.json'), 'utf8')) as { at: string }).at); } catch { return null; }
}

export const liveCouncilIo: CouncilIo = {
  output: liveOutput,
  now: () => Date.now(),
  landTarget: () => (require('../stage-slots/live.js') as typeof import('../stage-slots/live.js')).liveThroughputTargets().landsPerHour,
  doctorBase: root => meterBase(root, Date.now(), loadStageCapacity().sources.maxSnapshotAgeMin),
};

/** The row an owner's lever runs on, for the stages the hourly council chose. */
export function orderStages(root: string, table: StageTable, stages: readonly string[], nowMs: number): string[] {
  const p = loadStageCapacity(undefined, undefined, root);
  return writeRows(root, councilMinutes(table, p, nowMs).filter(r => r.stage && r.key === `stage:${r.stage}` && stages.includes(r.stage)), p, nowMs, new Date(nowMs).toISOString().slice(0, 16));
}

function writeRows(root: string, rows: readonly MinutesRow[], p: StageCapacityPolicy, nowMs: number, meeting: string): string[] {
  if (!councilExecutes(root)) {
    const table = readLatestTable(root, nowMs, 24 * 60); // not-policy: only the numbers beside a proposal
    propose(root, rows.map(r => {
      const s = table?.stages.find(x => x.id === r.stage);
      return { council: 'capacity', at: new Date(nowMs).toISOString(), stage: r.stage ?? r.key, seen: { value: s?.value, target: s?.target, queue: s?.queue },
        cause: r.cause, action: `${r.owner}: ${r.action}`, expected: r.verify, checkAt: r.due };
    }));
    return [];
  }
  const ledger = loadElanLedgerPolicy();
  const now = new Date(nowMs);
  const opened: string[] = [];
  const byPath = new Map<string, ReturnType<typeof rxRow>[]>();
  for (const r of rows) {
    const id = `tc:stage-capacity:${r.key}@${meeting}`;
    const row = rxRow({ id, elan: p.writer, kpi: r.kpi, symptom: `${r.cause}${r.subject?.length ? ` · 대상 ${r.subject.join(', ')}` : ''}`.slice(0, 400), actor: r.owner, door: r.action.slice(0, 600), due: r.due, verify: r.verify, succession: [...r.next] }, now, ledger);
    const path = r.owner === p.requests.resourceTo ? rxPath(root, 'guardian', {}, ledger) : rxPath(root, 'organ', { organ: 'tc' }, ledger);
    byPath.set(path, [...(byPath.get(path) ?? []), row]);
  }
  for (const [path, list] of byPath) {
    mkdirSync(join(path, '..'), { recursive: true });
    const subjects = new Map(rows.map(r => [`tc:stage-capacity:${r.key}@${meeting}`, r.subject]));
    opened.push(...appendRxOnce(path, list, r => ({ organ: 'tc', owner: r.actor, council: 'stage-capacity', ...(subjects.get(r.id)?.length ? { subject: subjects.get(r.id) } : {}) })).map(r => r.id));
  }
  return opened;
}

type Board = Pick<StageTable, 'stages' | 'at'>;
type Order = { stage: string | null; owner: string; action: string; due: string } | { stage: string; action: 'no action'; reason: string };
export function closeAgenda(root: string, chair: string, at: string, board: Board | null, orders: readonly Order[], signals: string[] = []) {
  const stages = board?.stages.filter(s => s.red) ?? [];
  const red = [...stages, ...signals.filter(id => !stages.some(s => s.id === id)).map(id => ({ id, owner: null }))];
  const decisions = red.length ? orders : [{ stage: null, reason: !board ? 'Board unavailable' : board.stages.some(s => s.red === null)
    ? 'No measured red stages. Some readings unavailable.' : 'All stages green', action: 'no action' }];
  const missing = red.filter(s => !orders.some(r => r.stage === s.id && ('reason' in r
    ? r.action === 'no action' && r.reason?.trim() : !!r.owner && (!s.owner || r.owner === s.owner) && r.action?.trim() && Number.isFinite(Date.parse(r.due)))));
  if (missing.length && councilExecutes(root)) {
    const ledger = loadElanLedgerPolicy();
    const path = rxPath(root, 'op', {}, ledger);
    const due = new Date(Date.parse(at) + loadStageCapacity().council.dueMin * MIN).toISOString();
    appendRxOnce(path, [rxRow({ id: `agenda:${chair}@${at}`, elan: 'council-audit', actor: chair, kpi: 'council_missing_decisions',
      symptom: `Missing decisions for ${missing.map(s => s.id).join(', ')}`, door: 'Reconvene and record an order or reason for each red stage',
      due, verify: `probe:file:${chair === 'COS' ? 'cos' : 'stage-capacity'}/council/last-tick.json#council_missing_decisions==0` }, new Date(at), ledger)]);
  }
  const { failureNumbers } = require('../failure-inbox/numbers.js') as typeof import('../failure-inbox/numbers.js');
  return { decisions, council_missing_decisions: missing.length, failures: failureNumbers(root, Date.parse(at)) };
}

function handHealth(root: string, now: number, policy: StageCapacityPolicy): { brains?: Record<string, BrainHealth>; observedAt?: string } {
  try {
    const snap = JSON.parse(readFileSync(convergeSnapshotPath(root), 'utf8'));
    const age = now - Date.parse(snap.at);
    if (age >= 0 && age <= policy.sources.maxSnapshotAgeMin * MIN) return { brains: snap.brains ?? {}, observedAt: snap.at };
  } catch { /* no measured sample */ }
  return {};
}

export async function runCapacityCouncil(context: CouncilContext, io: CouncilIo = liveCouncilIo, policy: StageCapacityPolicy = loadStageCapacity(undefined, undefined, context.input?.vars?.stateRoot)) {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const home = councilHomeOf(root);
  mkdirSync(home, { recursive: true });
  const release = acquireLockSync(join(home, '.lock'), { breakDeadHolder: true });
  try {
    const op = context.nodeInput.operation;
    const nowMs = io.now();
    if (op === 'gather') {
      const last = lastMeetingAt(root);
      const failureKpi = failureOpenKpi(root, nowMs);
      let previousSubjects: string[] = [];
      if (last !== null) {
        const previous = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
        previousSubjects = previous.failureKpi?.subjects ?? [];
      }
      const failureSummons = failureKpi.breached && failureKpi.subjects.some(id => !previousSubjects.includes(id));
      const due = failureSummons || last === null || nowMs - last >= (policy.council.everyMin - policy.council.slackMin) * MIN;
      // CAPACITY-COUNCIL-SKIP-GOAL: every tick (meeting or not) touches checked.json — the trigger goal — so an hourly window that
      // only finds the 2h meeting not yet due is done, not «missed» (12-21 09:23Z false council incident).
      writeFileSync(join(home, 'checked.json'), JSON.stringify({ at: new Date(nowMs).toISOString(), due: due ? 1 : 0, failureKpi, failureSummons, last: last === null ? null : new Date(last).toISOString() }));
      if (!due) {
        // The wake is hourly but a meeting is ~2 h: stamp the file's mtime (the trigger goal + the FED-AUDITOR organ-tick watch read it)
        // so a skipped wake still shows the organ alive. The meeting time stays in `at` — lastMeetingAt never reads the mtime.
        utimesSync(join(councilHomeOf(root), 'last-tick.json'), nowMs / 1000, nowMs / 1000);
        return { outcome: 'ok', due: 0, line: `직전 회의 ${Math.round((nowMs - last!) / MIN)}분 전 — 주기 ${policy.council.everyMin}분 안` };
      }
      const saved = readLatestTable(root, nowMs, policy.council.tableMaxAgeMin);
      let table = saved?.stages.every(s => s.lever) ? saved : stageCapacityTick(root, nowMs, io.landTarget(), { ...io.doctorBase(root), output: io.output }, policy);
      // Flow may request room. Only the capacity council decides whether to expand.
      const flowPath = join(root, 'flow-council/last-tick.json');
      if (existsSync(flowPath)) try {
        const flow = JSON.parse(readFileSync(flowPath, 'utf8'));
        if (flow.at <= nowMs && nowMs - flow.at <= policy.council.tableMaxAgeMin * MIN && Array.isArray(flow.demand)) {
          const extra = flow.demand.filter((r: {stage:string}) => ['train','pregate','review'].includes(r.stage) && !table.requests.some(q => q.kind === 'resource' && q.stage === r.stage));
          table = { ...table, requests: [...table.requests, ...extra.map((r: {stage:string;why:string}) => ({ ...r, kind:'resource', to:policy.requests.resourceTo }))] };
        }
      } catch (error) { console.error('Flow demand unavailable',error); }
      writeFileSync(join(home, 'agenda.json'), JSON.stringify({ at: new Date(nowMs).toISOString(), chair: policy.council.chair, attendees: policy.council.attendees, agenda: policy.council.agenda, failureKpi, failureSummons, ...handHealth(root, nowMs, policy), table }));
      return { outcome: 'ok', due: 1, red_stages: table.stages.filter(s => s.red).length, front: table.verdict.front ?? '', line: tableLine(table) };
    }
    const agenda = JSON.parse(readFileSync(join(home, 'agenda.json'), 'utf8')) as { at: string; table: StageTable; failureKpi?: ReturnType<typeof failureOpenKpi>; observedAt?: string; brains?: Record<string, BrainHealth> };
    if (op === 'act') {
      const meetingMs = Date.parse(agenda.at);
      const rows = councilMinutes(agenda.table, policy, meetingMs);
      if (agenda.failureKpi?.breached) {
        const k = agenda.failureKpi;
        const owner = liaisonOwner('failure-inbox');
        if (!owner) throw new Error('Failure inbox owner unavailable');
        rows.push({ key: `failure:${k.kpi}`, stage: null, owner, next: [policy.owner],
          cause: `${k.kpi}: ${k.value} > ${k.target}`, subject: k.subjects,
          action: 'Convene recovery triage for overdue failures; record a repair owner and closure evidence',
          kpi: k.kpi, due: new Date(meetingMs + policy.council.dueMin * MIN).toISOString(),
          verify: `probe:file:stage-capacity/council/checked.json#failureKpi.value<=${k.target}` });
      }
      for (const [brain, health] of Object.entries(agenda.brains ?? {})) {
        if (!health.violated) continue;
        rows.push({ key: `zero-hands:${brain}`, stage: 'hands', owner: policy.requests.resourceTo, next: [policy.owner],
          cause: `${brain}: observed ${agenda.observedAt ?? agenda.at}, no live hands since ${new Date(health.zeroSince!).toISOString()}, spawns ${health.successes}/${health.total}`,
          action: `Check CLI version and canary outcome before restoring a ${brain} hand`, kpi: 'brain_zero_hands',
          verify: `probe:file:loop-agents/guardian/hand-converge.json#brains.${brain}.live>=1`,
          due: new Date(meetingMs + policy.council.dueMin * MIN).toISOString() });
      }
      const opened = writeRows(root, rows, policy, meetingMs, agenda.at.slice(0, 16));
      return { outcome: 'ok', rows: rows.length, orders: rows.filter(r => r.key.startsWith('stage:')), opened, owners: [...new Set(rows.map(r => r.owner))] };
    }
    if (op === 'minutes') {
      const act = context.outputs.act ?? {};
      const coverage = closeAgenda(root, policy.council.chair, agenda.at, agenda.table, (act.orders ?? []) as Order[]);
      let supply = 'Supply measurements unavailable';
      try {
        const last = JSON.parse(readFileSync(join(root, 'supply-value/latest.json'), 'utf8'));
        if (nowMs >= last.at && nowMs - last.at <= policy.council.tableMaxAgeMin * MIN && typeof last.line === 'string') supply = last.line;
      } catch { /* A missing WATCH reading must not suppress the rest of the minutes. */ }
      const row = { ...coverage, failureKpi: agenda.failureKpi, at: agenda.at, chair: policy.council.chair, attendees: policy.council.attendees, agenda: policy.council.agenda,
        line: tableLine(agenda.table) + "\n" + coverage.failures.line + "\n" + supply +
          (agenda.failureKpi ? `\n${agenda.failureKpi.kpi}: ${agenda.failureKpi.value} (target <= ${agenda.failureKpi.target})` : ''), front: agenda.table.verdict.front, verdict: agenda.table.verdict.state,
        brains: agenda.brains, rates: agenda.table.rates, organs_breached: agenda.table.organs.filter(o => o.breached).map(o => `${o.actor}.${o.kpi}`),
        requests: agenda.table.requests, opened: act.opened ?? [], rows: act.rows || coverage.decisions.length };
      appendFileSync(join(home, 'minutes.jsonl'), `${JSON.stringify(row)}\n`);
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ ...coverage, failureKpi: row.failureKpi, at: row.at, line: row.line, front: row.front, opened: row.opened }));
      return { outcome: 'ok', minutes: row.line };
    }
    throw new Error(`capacity council: unknown operation ${op}`);
  } finally { release(); }
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!path) throw new Error('capacity council requires graph context');
    console.log(JSON.stringify(await runCapacityCouncil(JSON.parse(readFileSync(path, 'utf8')) as CouncilContext)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
  process.exit();
}
