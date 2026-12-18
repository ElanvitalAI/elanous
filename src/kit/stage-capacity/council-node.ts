// PIPELINE CAPACITY COUNCIL — the cmd node of graphs/triggers/capacity-council.yaml (recipe capacity-council-node · one operation per node).
// 대표 12-18 13:0x «2시간마다 회의해서 간격이 문제면 누군가 파이프라인별 용량을 보고 있어야» — the same shape as the release planning council
// (내부 문서 `SUPPLY-PLANNING` §3): a shared-ledger agenda (stage table · front red · organ KPIs · capacity requests) · attendees
// resolved from liaison-map (stage-capacity.yaml council) · output = ledger rows, never mail:
//   gather  — the meeting is due (last minutes older than every_min − slack) · the table (the doctor's latest ≤ table_max_age_min, else
//             measured now with the doctor's last observation as the base readings)
//   act     — council minutes → one Rx row per red stage · breached organ KPI · capacity request (cause · action · owner · due = next
//             meeting) in the TC organ ledger (resource requests: the guardian ledger) · verify = probe:file on latest.json `met`
//   minutes — <stateRoot>/stage-capacity/council/minutes.jsonl ⊕ last-tick.json (agenda · attendees · rows opened)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { appendRxOnce, loadElanLedgerPolicy, rxPath, rxRow } from '../elan-ledger/index.js';
import { councilMinutes, tableLine, type MinutesRow, type StageCapacityPolicy, type StageTable } from './index.js';
import { loadStageCapacity, readLatestTable, stageCapacityHome, stageCapacityTick, type DoctorBase } from './live.js';

const MIN = 60_000; // not-policy: unit conversion

export interface CouncilContext {
  nodeInput: { operation: string };
  input?: { vars?: { stateRoot?: string } };
  outputs: Record<string, Record<string, unknown> | undefined>;
}
export interface CouncilIo {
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
  now: () => Date.now(),
  landTarget: () => (require('../stage-slots/live.js') as typeof import('../stage-slots/live.js')).liveThroughputTargets().landsPerHour,
  doctorBase: (root) => {
    const empty: DoctorBase = { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null };
    try {
      const path = join(root, 'loop-agents', 'bottleneck-doctor', 'observations.jsonl');
      if (!existsSync(path)) return empty;
      const { tailSince } = require('./live.js') as typeof import('./live.js');
      const last = tailSince(path, 262_144, 0)?.rows.at(-1) as { metrics?: Record<string, number | null> } | undefined; // not-policy: last row fits in 256 KB
      const m = last?.metrics ?? {};
      return { idleWithWork: m.idle_with_work ?? null, pregateWaiting: m.pregate_waiting ?? null, pregateRoom: m.pregate_desk_room ?? null, landsPerHour: m.lands_per_hour ?? null,
        trainQueue: m.land_queue_depth ?? null, reviewWaiting: [m.review_waiting ?? null, m.review_train_waiting ?? null, m.review_held_prs ?? null] };
    } catch { return empty; }
  },
};

function writeRows(root: string, rows: readonly MinutesRow[], p: StageCapacityPolicy, nowMs: number, meeting: string): string[] {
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

export async function runCapacityCouncil(context: CouncilContext, io: CouncilIo = liveCouncilIo, policy: StageCapacityPolicy = loadStageCapacity()) {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const home = councilHomeOf(root);
  mkdirSync(home, { recursive: true });
  const release = acquireLockSync(join(home, '.lock'), { breakDeadHolder: true });
  try {
    const op = context.nodeInput.operation;
    const nowMs = io.now();
    if (op === 'gather') {
      const last = lastMeetingAt(root);
      const due = last === null || nowMs - last >= (policy.council.everyMin - policy.council.slackMin) * MIN;
      if (!due) return { outcome: 'ok', due: 0, line: `직전 회의 ${Math.round((nowMs - last!) / MIN)}분 전 — 주기 ${policy.council.everyMin}분 안` };
      const table = readLatestTable(root, nowMs, policy.council.tableMaxAgeMin)
        ?? stageCapacityTick(root, nowMs, io.landTarget(), io.doctorBase(root), policy);
      writeFileSync(join(home, 'agenda.json'), JSON.stringify({ at: new Date(nowMs).toISOString(), chair: policy.council.chair, attendees: policy.council.attendees, agenda: policy.council.agenda, table }));
      return { outcome: 'ok', due: 1, red_stages: table.stages.filter(s => s.red).length, front: table.verdict.front ?? '', line: tableLine(table) };
    }
    const agenda = JSON.parse(readFileSync(join(home, 'agenda.json'), 'utf8')) as { at: string; table: StageTable };
    if (op === 'act') {
      const meetingMs = Date.parse(agenda.at);
      const rows = councilMinutes(agenda.table, policy, meetingMs);
      const opened = writeRows(root, rows, policy, meetingMs, agenda.at.slice(0, 16));
      return { outcome: 'ok', rows: rows.length, opened, owners: [...new Set(rows.map(r => r.owner))] };
    }
    if (op === 'minutes') {
      const act = context.outputs.act ?? {};
      const row = { at: agenda.at, chair: policy.council.chair, attendees: policy.council.attendees, agenda: policy.council.agenda,
        line: tableLine(agenda.table), front: agenda.table.verdict.front, verdict: agenda.table.verdict.state,
        rates: agenda.table.rates, organs_breached: agenda.table.organs.filter(o => o.breached).map(o => `${o.actor}.${o.kpi}`),
        requests: agenda.table.requests, opened: act.opened ?? [], rows: act.rows ?? 0 };
      appendFileSync(join(home, 'minutes.jsonl'), `${JSON.stringify(row)}\n`);
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: row.at, line: row.line, front: row.front, opened: row.opened }));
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
