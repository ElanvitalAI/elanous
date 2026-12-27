import { readJson as readJsonSafe } from '../homeostasis/ledger.js';
import { watchNumbers } from '../director-catch/axes.js';
// PIPELINE COUNCIL — the cmd node of graphs/triggers/pipeline-council.yaml (recipe pipeline-council-node · one operation per node).
// temporary typecheck probe
// The I/O half of src/kit/pipeline-council/index.ts: read the declared sources · persist the council ledger · post the ladder mails ·
// call the COS stage-capacity door (kit/pipeline stageCapacityStep — the existing formal door · GUARDIAN executes the desired row).
// State: <stateRoot>/cos/council/{state.json · rx.jsonl · minutes.jsonl · last-tick.json}.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, appendFileSync, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { liveOutput, type OutputIo } from '../stage-capacity/output.js';
import { reviewNumbers } from '../review-loop/fleet.js';
import type { StageId } from '../stage-capacity/index.js';
import { pipelineBoard, readLatestTable, stageCapacityTick } from '../stage-capacity/live.js';
import { closeAgenda, liveCouncilIo, orderStages } from '../stage-capacity/council-node.js';
import { parse } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { seatStateRoot } from '../../loop-agent/bodies/run-lifecycle-shared.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { spawnElanousBun } from '../../instance/spawn-elanous.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { loadElanLedgerPolicy, rxRow } from '../elan-ledger/index.js';
import { councilExecutes, propose, type Proposal } from '../council-acts/index.js';
import { parseLiaisonMap } from '../liaison/index.js';
import {
  boardText, chairDecision, evalSignal, foldTable, frontRed, minutesLine, parseCouncilPolicy, prescribe, redLineOf, resolveWants, reviewRx,
  type CouncilPolicy, type WantBound, type CouncilState, type LadderAction, type PriorMeeting, type Readings,
  type SignalVerdict, type SourceSpec, type StageRow, type ActingBodyResolve,
} from './index.js';

import { checkActs, councilPage, decideActs, organisational, readActs, type Act, type ActIo } from './acts.js';
import { launcherFacts, launcherJam } from './launcher.js';
import { barWhy, leverOutcomes, type LeverSaid, type Meeting } from './bars.js';
import { verifyHandsOffNoClaudeDay, type HandsOffEvidence } from './hands-off.js';

export const ADDRESS = 'COS';
const REPO = resolve(import.meta.dir, '../../..');

export function loadCouncil(root = REPO): { policy: CouncilPolicy; owners: Record<string, string>; deputies: Record<string, string> } {
  const map = parse(readFileSync(join(root, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as {
    actors?: Record<string, { deputy?: string }>;
    rnr: { domains: Record<string, { A: string }> };
  };
  const owners = Object.fromEntries(Object.entries(map.rnr.domains).map(([k, v]) => [k, v.A]));
  const deputies = Object.fromEntries(
    Object.entries(map.actors ?? {})
      .filter(([, v]) => typeof v?.deputy === 'string' && v.deputy.trim())
      .map(([k, v]) => [k, v.deputy!.trim()]),
  );
  const { policy, errors } = parseCouncilPolicy(parse(readFileSync(join(root, 'graphs', 'policies', 'pipeline-council.yaml'), 'utf8')), new Set(Object.keys(owners)));
  if (!policy) throw new Error(`pipeline-council policy: ${errors.join(' · ')}`);
  return { policy: resolveWants(policy, wantLookup(root)), owners, deputies };
}

/** `want` refs → the KPI owner's own want: `<kpi>` = liaison-map kpi_tree (its $rail refs resolved by kit/liaison) ·
 *  `<agent>/<kpi>` = graphs/loop-agents/<agent>/agent.yaml kpis (numbers only · a $policies ref stays unresolved). */
export function wantLookup(root = REPO): (ref: string) => WantBound | null {
  const mapPath = join(root, 'graphs', 'policies', 'liaison-map.yaml');
  let tree: readonly { kpi: string; want: WantBound | null }[] = [];
  try { tree = parseLiaisonMap(readFileSync(mapPath, 'utf8'), mapPath).map?.kpiTree.stages ?? []; } catch { tree = []; }
  return (ref) => {
    if (ref === 'main_red_to_green_min' || ref === 'known_failing_tests_on_main') {
      const { landLimits } = require('../../land-graph/train/main-red-kpi.js') as typeof import('../../land-graph/train/main-red-kpi.js');
      return { at_most: landLimits(undefined, root).limits[ref]! };
    }
    const slash = ref.indexOf('/');
    if (slash < 0) return tree.find(st => st.kpi === ref)?.want ?? null;
    try {
      const doc = parse(readFileSync(join(root, 'graphs', 'loop-agents', ref.slice(0, slash), 'agent.yaml'), 'utf8')) as { kpis?: Record<string, unknown>[] };
      const row = (doc.kpis ?? []).find(k => k?.name === ref.slice(slash + 1));
      if (typeof row?.at_least === 'number') return { at_least: row.at_least };
      if (typeof row?.at_most === 'number') return { at_most: row.at_most };
    } catch { /* unreadable → unresolved */ }
    return null;
  };
}

export const councilHome = (root: string): string => join(root, 'cos', 'council');
const expand = (path: string, root: string): string => path.replace('{stateRoot}', root).replace('{seatState}', seatStateRoot());

export function tailRows(path: string, bytes: number): Record<string, unknown>[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift();
    return lines.flatMap(line => { try { const v = JSON.parse(line); return v && typeof v === 'object' ? [v] : []; } catch { return []; } });
  } finally { closeSync(fd); }
}

async function readCli(argv: readonly string[], timeoutMs: number): Promise<{ ok: boolean; value?: unknown; error?: string }> {
  const proc = spawnElanousBun(argv, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  proc.stdin.end();
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [out] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    const start = out.indexOf('{');
    return start >= 0 ? { ok: true, value: JSON.parse(out.slice(start)) } : { ok: false, error: `no JSON (rc ${proc.exitCode})` };
  } catch (e) { return { ok: false, error: String(e).slice(0, 160) }; } finally { clearTimeout(timer); }
}

export async function readSources(policy: CouncilPolicy, root: string, now: number): Promise<Readings> {
  const entries = await Promise.all(Object.entries(policy.sources).map(async ([id, s]: [string, SourceSpec]) => {
    try {
      if (s.kind === 'cli') return [id, await readCli(s.argv!, policy.meeting.source_timeout_ms)] as const;
      const path = expand(s.path!, root);
      if (!existsSync(path)) return [id, { ok: false, error: 'missing' }] as const;
      if (s.kind === 'mtime') return [id, { ok: true, ageMin: (now - statSync(path).mtimeMs) / 60_000 }] as const;
      if (s.kind === 'file') return [id, { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) }] as const;
      if (s.kind === 'jsonl' && path.endsWith('/cell-writer-leases.jsonl')) {
        const { fileLeaseStore, foldLeases } = await import('../../nexus/cell-writer-lease.js');
        const rows = [...foldLeases(fileLeaseStore(path).read()).values()].map(row => ({
          ...row,
          claimAt: row.lastReceiptAt ?? row.startedAt,
        }));
        return [id, { ok: true, rows }] as const;
      }
      const rows = tailRows(path, policy.meeting.tail_bytes);
      return [id, s.kind === 'last' ? { ok: rows.length > 0, value: rows.at(-1) } : { ok: true, rows }] as const;
    } catch (e) { return [id, { ok: false, error: String(e).slice(0, 160) }] as const; }
  }));
  return Object.fromEntries(entries);
}

function readState(root: string): CouncilState {
  try { return JSON.parse(readFileSync(join(councilHome(root), 'state.json'), 'utf8')) as CouncilState; } catch { return { rx: [], notices: {} }; }
}
function writeState(root: string, state: CouncilState) {
  mkdirSync(councilHome(root), { recursive: true });
  const path = join(councilHome(root), 'state.json');
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(state));
  renameSync(`${path}.${process.pid}.tmp`, path);
}
const append = (path: string, row: unknown) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, JSON.stringify(row) + '\n'); };

interface StoredMeeting extends PriorMeeting { readonly prescribed?: string; readonly decision_kind?: string }

/** Earlier meetings, oldest first, as the minutes ledger stored them (a torn line is skipped, never invented). */
/** What an owner's levers answered, oldest first (the row `rx-sub-hook` writes). */
function leverSaid(root: string, owner: string): LeverSaid[] {
  return rowsOf(join(root, 'elan/rx-levers', `${owner}.jsonl`), 2_000_000) as unknown as LeverSaid[];
}
/** A ledger nobody wrote yet has no rows. */
const rowsOf = (path: string, bytes: number) => existsSync(path) ? tailRows(path, bytes) : [];

function priorMeetings(root: string): StoredMeeting[] {
  try {
    return readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').split('\n').flatMap(line => {
      try {
        const row = JSON.parse(line) as { red?: unknown; prescribed?: unknown; decision_kind?: unknown };
        return typeof row.red === 'string' ? [{ red: row.red,
          ...(typeof row.prescribed === 'string' ? { prescribed: row.prescribed } : {}),
          ...(typeof row.decision_kind === 'string' ? { decision_kind: row.decision_kind } : {}) }] : [];
      } catch { return []; }
    });
  } catch { return []; }
}

/** The first line of a meeting: whether the previous meeting's prescription closed (COUNCIL-MUST-DECIDE). */
/** COUNCIL-DECIDE-ACTING-BODY: the chair's owner → the first acting body (kit/elan-ledger resolveLiveOwnerBody · the canonical walk). */
function liveActingBody(root: string, now: Date, seats: readonly string[]): ActingBodyResolve {
  const ol = require('../elan-ledger/owner-liveness.js') as typeof import('../elan-ledger/owner-liveness.js');
  let live: import('../elan-ledger/owner-liveness.js').OwnerLiveness | null = null;
  return owner => {
    try {
      live ??= ol.liveOwnerLiveness(root, now);
      const { resolved } = ol.resolveLiveOwnerBody(owner, live, { exclude: seats });
      return { body: resolved.resolved_body, proxy: resolved.proxy === true, why: resolved.why };
    } catch { return { body: '', proxy: true, why: 'owner body unavailable' }; } // unknown is not an acting body
  };
}

function priorResultLine(prior: readonly StoredMeeting[], openNow: boolean): string {
  const last = prior.at(-1);
  if (!last) return 'prior: none';
  const named = typeof last.prescribed === 'string' && last.prescribed !== '';
  const closed = named && !openNow;
  return named ? (closed ? `prior: closed ${last.prescribed}` : `prior: open ${last.prescribed}`) : 'prior: none';
}

function wouldProposal(g: Gathered, stage: string, action: string, cause: string, checkAt: string): Proposal {
  const s = g.pipeline?.stages.find(x => x.id === stage);
  return { council: 'pipeline', at: new Date(g.at).toISOString(), stage, seen: { value: s?.value, target: s?.target, queue: s?.queue }, cause: s?.why ?? cause, action, ...(g.cannot_tell ? { cannotTell: g.cannot_tell } : {}), expected: s ? `value above ${s.value ?? 'not measured'}` : `${cause} is no longer red`, checkAt };
}

function postJointLedger(root: string, input: Parameters<typeof import('../fed-health-ledger/live.js').postFedHealth>[1], now: Date, io: Io) {
  try {
    const { postFedHealth } = require('../fed-health-ledger/live.js') as typeof import('../fed-health-ledger/live.js');
    postFedHealth(root, input, now, undefined, {
      mail: io.post === liveIo.post ? undefined : () => null,
    });
  } catch { /* fail-soft: joint ledger policy unreadable or malformed */ }
}

function appendRxTransition(home: string, rx: import('./index.js').CouncilRx, policy: CouncilPolicy, at: number, boardId: string, event: string, to?: string, depth?: number | null) {
  const base = rxRow({
    id: rx.id, elan: ADDRESS, kpi: rx.signal, symptom: `${rx.stage}:${rx.signal}`,
    actor: rx.owner, door: rx.action, due: rx.due, verify: `probe:council-not-red:${rx.signal}`,
    succession: policy.ladder.slice(1),
  }, new Date(at), loadElanLedgerPolicy());
  append(join(home, 'rx.jsonl'), {
    ...base,
    actor: rx.holder,
    step: rx.step,
    status: rx.status,
    stage: rx.stage,
    board: boardId,
    event,
    ...(to ? { to } : {}),
    ...(depth !== undefined ? { depth } : {}),
  });
}

function issueCouncilRx(
  root: string, home: string, boardId: string, policy: CouncilPolicy, stage: StageRow, signalId: string, g: Gathered, acting: boolean, io: Io,
) {
  const { state, opened, folded } = prescribe(readState(root), policy, stage, signalId, g.verdicts, [], g.at);
  if (acting) writeState(root, state);
  if (opened && !acting) propose(root, [wouldProposal(g, opened.stage, `${opened.owner}: ${opened.action}`, opened.signal, opened.due)]);
  if (opened && acting) {
    append(join(home, 'rx.jsonl'), { ...rxRow({ id: opened.id, elan: ADDRESS, kpi: opened.signal, symptom: `${opened.stage}:${opened.signal}`, actor: opened.owner,
      door: opened.action, due: opened.due, verify: `probe:council-not-red:${opened.signal}`, succession: policy.ladder.slice(1) }, new Date(g.at), loadElanLedgerPolicy()), stage: opened.stage, board: boardId });
    io.post(root, `council:rx:${opened.id}`, opened.owner,
      `[COS 파이프라인 회의 · 처방] 맨 앞 빨강 단계 = ${stage.label} (${opened.signal})\n원인: ${opened.signal} 값 ${JSON.stringify(g.verdicts.find(v => v.id === opened.signal)?.values ?? [])}\n행동: ${opened.action}\n기한: ${opened.due} (다음 회의가 다시 잰다 · 안 줄면 ${policy.ladder.slice(1).join(' → ')})`, 'request');
    const diagId = `fh:diagnose:${ADDRESS}:${opened.id}`;
    const nowDate = new Date(g.at);
    postJointLedger(root, {
      kind: 'diagnose', from: ADDRESS, subject: `${opened.stage}:${opened.signal}`, owner: opened.owner,
      body: `Stage ${opened.stage} red on ${opened.signal}`, id: diagId,
    }, nowDate, io);
    postJointLedger(root, {
      kind: 'prescribe', from: ADDRESS, to: opened.owner, subject: `${opened.stage}:${opened.signal}`, owner: opened.owner,
      due: new Date(opened.due), parent: diagId, body: opened.action, id: `fh:prescribe:${ADDRESS}:${opened.id}`,
    }, nowDate, { ...io, post: () => {} });
  }
  return { opened, folded };
}

type ActBoard = Parameters<typeof decideActs>[1];
type ActDoors = ActIo & { taken(cell: string): boolean };

/** The live doors: what the levers answered, the row they run on, one ops-value step as TC, and the repair cell. */
function liveActs(root: string, now: number, acting = true): ActDoors {
  const cells = () => {
    const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    const { liveWorkingVersion } = require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js');
    return listChecklist(liveWorkingVersion().version).items;
  };
  const taken = (id: string) => { const c = cells().find(x => x.id === id); return !!c && (!!c.claimedBy || c.status !== 'yellow'); };
  return {
    said: owner => leverSaid(root, owner), taken,
    order: stage => { if (acting) orderStages(root, readLatestTable(root, now, 24 * 60)!, [stage], now); },
    async value(stage, barred) {
      const { tune } = await import('../flow-council/levers.js');
      const r = await tune(root, now, 30 * 60_000, undefined, undefined, { stage: stage as StageId, barred }) as { status: string; key?: string; from?: number; to?: number };
      return (r.status === 'applied' || r.status === 'proposed') && r.key !== undefined ? { key: r.key, from: r.from!, to: r.to! } : null;
    },
    async setBack(stage) {
      const { revertedSteps, stageKeys } = await import('../flow-council/levers.js'), keys = new Set(stageKeys(stage));
      return new Map(revertedSteps(root, now).filter(r => keys.has(r.key)).map(r => [r.key, r.why]));
    },
    cause: s => { const why = launcherJam(s, launcherFacts(root, now)); return why ? { owner: 'FLEET-LEAD', why } : null; },
    async cell(s, tried, cause) {
      // The open repair cell of this stage, else a new one: a closed cell is finished work, not a place for the next jam.
      const name = `COUNCIL-UNBLOCK-${s.id.toUpperCase()}-`;
      const open = cells().find(c => c.id.startsWith(name) && /^\d+$/.test(c.id.slice(name.length)) && (c.status === 'yellow' || c.status === 'red'));
      const lines = [...(cause ? [`Cause: ${cause}`] : []), ...[...tried].map(([k, why]) => `Tried ${k}: ${why}`)];
      if (open) { // whoever repairs it later must read what was tried since it was opened
        const added = lines.filter(l => !(open.body ?? '').includes(l));
        if (added.length && acting) {
          const { setItem } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
          const { liveWorkingVersion } = require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js');
          setItem(liveWorkingVersion().version, open.id, { body: [open.body ?? '', ...added].join('\n') }, 'TC');
        }
        return { id: open.id, taken: taken(open.id) };
      }
      const id = name + new Date(now).toISOString().replace(/\D/g, '').slice(2, 14);
      if (!acting) return { id, taken: false };
      const { register } = await import('../flow-council/levers.js');
      const proof = { kind: 'sim', ref: `supervisors/${id}`, status: 'new' } as const;
      const done = `Replay the stuck ${s.id} stage from the numbers below and show that its queue goes down.`;
      register(root, { id, title: `Unblock the ${s.id} stage`, priority: 'P0', doneCriterion: done,
        body: [`Stage ${s.id} · owner ${s.owner} · ${s.why}`, ...lines].join('\n'),
        contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: done, security4: 'none', proof }],
          edges: [{ id: 'E1', case: 'Without the repair the queue stays', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `The ${s.id} queue of the meeting`, proof }] },
        origin: { by: 'generator', generator: 'pipeline-council', purpose: 'work' } } as never);
      return { id, taken: taken(id) };
    },
  };
}

export interface Io {
  output?: OutputIo;
  readSources(policy: CouncilPolicy, root: string, now: number): Promise<Readings>;
  post(root: string, key: string, to: string, body: string, intent: 'request' | 'info' | 'decision'): void;
  capacity(root: string, now: Date): string[];
  now(): number;
  /** The doors the chair acts through · absent (scenes) = the meeting only prescribes. */
  acts?(root: string, now: number, acting?: boolean): ActDoors;
  /** COUNCIL-DECIDE-ACTING-BODY: the chair's owner → the first acting body · absent (scenes) = the declared owner */
  actingBody?(root: string, now: Date, seats: readonly string[]): ActingBodyResolve;
}
export const liveIo: Io = {
  output: liveOutput,
  acts: liveActs,
  readSources,
  actingBody: (root, now, seats) => liveActingBody(root, now, seats),
  post(root, key, to, body, intent) {
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try { appendOnce(store, key, () => ({ from: ADDRESS, to, body, intent, refs: [key] })); } finally { store.close(); }
  },
  capacity(root, now) {
    const { stageCapacityStep } = require('../pipeline/live.js') as typeof import('../pipeline/live.js');
    return stageCapacityStep(root, now);
  },
  now: () => Date.now(),
};

interface Context {
  /** the graph run (one meeting) — the runner's context file carries it */
  runId?: string;
  nodeInput: { operation: string };
  input?: { vars?: { stateRoot?: string; readingsFile?: string; handsOffEvidenceFile?: string } };
  outputs: Record<string, Record<string, unknown> | undefined>;
}
interface Gathered { numbers: ReturnType<typeof watchNumbers>; pipeline: ReturnType<typeof pipelineBoard>; at: number; verdicts: SignalVerdict[]; table: StageRow[]; unreadable: string[]; cannot_tell?: string }

/** One meeting step. Every op reads the gather output (the table is measured once per meeting). */
export async function runCouncilNode(context: Context, io: Io = liveIo, loaded: { policy: CouncilPolicy; owners: Record<string, string>; deputies?: Record<string, string> } = loadCouncil()) {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const { policy, owners, deputies } = loaded;
  const op = context.nodeInput.operation;
  // HANDS-OFF-NO-CLAUDE-DAY: this is the shipped command entry for the 24-hour verifier. The scene may replace
  // only the external fleet evidence file; the report and all pass/fail decisions are made by the product.
  if (op === 'hands-off-verify') {
    const evidenceFile = context.input?.vars?.handsOffEvidenceFile;
    if (!evidenceFile) throw new Error('hands-off-verify requires handsOffEvidenceFile');
    const verification = verifyHandsOffNoClaudeDay(JSON.parse(readFileSync(evidenceFile, 'utf8')) as HandsOffEvidence);
    return { outcome: 'ok', ...verification };
  }
  // COUNCIL-DECIDES-BUT-DOES-NOT-ACT: the meeting measures, decides and writes its minutes, and no door behind it opens.
  let acting = councilExecutes(root);
  if (!acting) io = { ...io, post: () => {}, capacity: () => ['The council does not act'] };
  const home = councilHome(root);
  mkdirSync(home, { recursive: true });
  const release = acquireLockSync(join(home, '.lock'), { breakDeadHolder: true });
  try {
    if (op === 'gather') {
      const now = io.now();
      // sim seam (scenes): a readings file replaces the live sources — the rest of the meeting is the same code
      const file = context.input?.vars?.readingsFile;
      const readings: Readings = file ? JSON.parse(readFileSync(file, 'utf8')) as Readings : await io.readSources(policy, root, now);
      const verdicts = policy.signals.map(s => evalSignal(s, readings, now));
      const table = foldTable(policy, verdicts, owners);
      const unreadable = Object.entries(readings).filter(([, r]) => !r.ok).map(([id]) => id);
      const state = readState(root);
      const day = new Date(now).toISOString().slice(0, 10);
      for (const id of unreadable) {
        if (state.notices[id] === day) continue;
        state.notices[id] = day;
        io.post(root, `council:unreadable:${id}:${day}`, policy.meeting.unmeasured_notice_to,
          `[COS 파이프라인 회의 · 관측 결함] 원천 ${id} 를 읽지 못함(${readings[id]?.error ?? '?'}) — 그 단계는 회의에서 ⚪ 미측정(초록 아님)`, 'info');
      }
      writeState(root, state);
      const front = frontRed(table);
      let pipeline: { at: string; stages: NonNullable<ReturnType<typeof pipelineBoard>>['stages']; verdict: NonNullable<ReturnType<typeof pipelineBoard>>['verdict']; tooOld?: boolean } | null = pipelineBoard(root, now), old = '';
      if (!pipeline && (pipeline = pipelineBoard(root, now, true))) old = `table ${Math.round((now - Date.parse(pipeline.at)) / 60_000)} min old\n`; // not-policy: unit conversion
      if (!pipeline) {
        const base = { ...liveCouncilIo.doctorBase(root), output: file ? undefined : io.output };
        const { at, stages, verdict } = stageCapacityTick(root, now, liveCouncilIo.landTarget(), base);
        pipeline = { at, stages, verdict };
      }
      const reds = new Set([...table.filter(r => r.state === 'red'), ...(pipeline?.stages.filter(s => s.red) ?? [])].map(s => s.id));
      const flow = readJsonSafe(join(root, 'flow-council/last-tick.json')) as {prior?:unknown} | null;
      return { outcome: 'ok', at: now, verdicts, table, pipeline: { ...pipeline, numbers: reviewNumbers(root, now) }, numbers: watchNumbers(root,now), flowVerification: JSON.stringify(flow?.prior ?? []), unreadable, red_stages: reds.size,
        board: old + boardText(pipeline?.stages ?? [], verdicts, front),
        front: front?.id ?? '', front_reds: front?.red.length ?? 0, tie: (front?.red.length ?? 0) >= 2 ? 1 : 0, line: minutesLine(table), cannot_tell: pipeline?.tooOld ? `The stage table is ${old.trim().slice(6)}` : '' };
    }
    // CORE4-COUNCIL-WHOLE-BOARD: the whole board before any judgement · a judgement contradiction → the graph re-reads it whole
    if (op === 'board' || op === 'board-recheck') return await boardStep(op, context, root);
    if (op === 'core4') return core4Step(context, root);
    // A meeting on a readings file never touches the operating house.
    const live = !context.input?.vars?.readingsFile || io.acts !== liveIo.acts || !sameInstanceRoot(root, prodInstanceRoot());
    if (op === 'check') return checkStep(root, home, live ? io : { ...io, acts: undefined }, policy, !!context.input?.vars?.readingsFile);
    const g = context.outputs.gather as unknown as Gathered | undefined;
    if (!g) throw new Error('pipeline council: gather output missing');
    if (op === 'review') {
      if (!acting) return { outcome: 'ok', op_step: 0, autopsy_due: 0, cards: [], autopsy: [], verified: [] };
      const state = readState(root);
      const prevLen = new Map(state.rx.map(r => [r.id, r.history.length]));
      const { state: next, actions, autopsy } = reviewRx(state, policy, g.verdicts, g.at, deputies,
        io.actingBody?.(root, new Date(g.at), policy.ladder.slice(1)));
      writeState(root, next);
      const boardId = boardIdOf(context);
      for (const r of next.rx) {
        if (r.history.length > (prevLen.get(r.id) ?? 0)) {
          const ev = r.history.at(-1)!;
          appendRxTransition(home, r, policy, g.at, boardId, ev.event, ev.to, ev.depth);
        }
      }
      for (const a of actions.filter(x => x.kind === 'mail' || x.kind === 'nudge')) io.post(root, a.key, a.to, a.body, 'request');
      for (const a of actions.filter(x => x.kind === 'joint-p0')) {
        const r = next.rx.find(x => x.id === a.rx);
        if (r) {
          postJointLedger(root, {
            kind: 'escalate', from: ADDRESS, to: 'OP', subject: `${r.stage}:${r.signal}`, severity: 'P0',
            owner: r.owner, due: new Date(r.due), body: a.body, id: `fh:escalate:${ADDRESS}:${r.id}`,
          }, new Date(g.at), io);
        }
      }
      const cards = actions.filter(x => x.kind === 'op-card');
      return { outcome: 'ok', op_step: cards.length, autopsy_due: autopsy.length, cards, autopsy,
        verified: next.rx.filter(r => r.status === 'verified' && r.history.at(-1)?.at === new Date(g.at).toISOString()).map(r => r.id) };
    }
    if (op === 'card') {
      const cards = ((context.outputs.review?.cards ?? []) as LadderAction[]);
      const auto = context.outputs.autopsy as Record<string, unknown> | undefined;
      for (const c of cards) {
        io.post(root, c.key, 'OP', `🔴 [OP 일급 결정 · COS 파이프라인 회의] ${c.body}${auto ? `\n부검: ${String(auto.outcome ?? auto.result ?? '-')}` : ''}\n결정: 주인 교체 · 범위 조정 · 상한 국면 — 아무것도 안 하면 다음 회의가 다시 잰다`, 'decision');
      }
      return { outcome: 'ok', carded: cards.length };
    }
    // A meeting that cannot tell decides, but nothing is carried out: no act, prescription or miss of it is left for a later meeting to judge.
    if (g.cannot_tell) { acting = false; io = { ...io, post: () => {}, capacity: () => ['The council cannot tell'] }; }
    if (op === 'prescribe') {
      const front = frontRed(g.table);
      const due = new Date(g.at + policy.meeting.due_min * 60_000).toISOString();
      const board = g.pipeline as ActBoard | null;
      // a meeting on a readings file never acts on the live HQ
      const doors = policy.acts && board && live ? io.acts?.(root, g.at, acting) : undefined;
      // What the last acts brought comes first, also when the check between the meetings did not run: an order nobody ran is not given again.
      if (doors) checkActs(home, board!, policy.acts!, doors, g.at);
      const acts = doors ? await decideActs(home, board!, policy.acts!, doors, g.at, acting) : [];
      const meetings = rowsOf(join(home, 'minutes.jsonl'), policy.meeting.tail_bytes) as unknown as Meeting[], bar = policy.meeting.same_order;
      const orders: Parameters<typeof closeAgenda>[4][number][] = doors ? (board!.stages).filter(s => s.red).map(s => {
        const a = acts.find(x => x.stage === s.id);
        return a ? { stage: s.id, owner: a.owner, action: a.what, due: a.due } : { stage: s.id, action: 'no action', reason: `The meeting acts on ${acts.map(x => x.stage).join(', ')} first` };
      }) : (g.pipeline?.stages ?? []).filter(s => s.red).map(s => {
        const why = bar && s.lever ? barWhy(leverOutcomes(s.owner, s.lever, leverSaid(root, s.owner), meetings, { at: new Date(g.at).toISOString(), pipeline: g.pipeline }, bar.better_ratio), bar.bar_h, g.at) : null;
        if (why) return { stage: s.id, owner: s.owner, action: 'no action', reason: `Same order, no result: ${s.lever} · ${why}` };
        io.post(root, `council:stage:${s.id}@${g.pipeline!.at}`, s.owner, `${s.id}: ${s.why}. Use ${s.lever} by ${due}`, 'request');
        return { stage: s.id, owner: s.owner, action: s.lever!, due };
      });
      for (const s of g.table.filter(s => s.state === 'red' && !orders.some(o => o.stage === s.id))) {
        if (s.id !== front?.id) orders.push({ stage: s.id, action: 'no action', reason: !front ? 'No eligible signal for a prescription' : 'Address the first blocking signal before downstream symptoms' });
      }
      if (!acting) propose(root, orders.flatMap(o => 'due' in o ? [wouldProposal(g, o.stage ?? '', `${o.owner}: ${o.action}`, '', o.due)] : []));
      if (!front) return { outcome: 'ok', acts, orders, opened: '', capacity_bound: false };
      const choice = String((context.outputs.cause as Record<string, unknown> | undefined)?.choice ?? 'front');
      let targetStage = front;
      let signalId = (choice === 'alternate' ? front.red[1] : undefined) ?? front.red[0]!;
      let { opened, folded } = issueCouncilRx(root, home, boardIdOf(context), policy, targetStage, signalId, g, acting, io);
      // C2: a covered front stage never erases the meeting's prescription — the next red stage gets the Rx.
      if (!opened && folded) {
        for (const st of g.table) {
          if (st.id === front.id || st.state !== 'red' || !st.red.length || !st.owner) continue;
          const nextSig = st.red[0]!;
          const res = issueCouncilRx(root, home, boardIdOf(context), policy, st, nextSig, g, acting, io);
          if (res.opened) {
            targetStage = st;
            signalId = nextSig;
            opened = res.opened;
            folded = null;
            break;
          }
        }
      }
      // C2: output rows (served nexus · memory floor) get their own Rx.
      const ownRxOpened: string[] = [];
      let ownCapacityBound = false;
      for (const extraSig of policy.signals.filter(s => s.own_rx)) {
        if (extraSig.id === opened?.signal) continue;
        const v = g.verdicts.find(x => x.id === extraSig.id);
        if (v?.red !== true) continue;
        const owner = owners[extraSig.domain] ?? null;
        if (!owner) continue;
        const st: StageRow = { id: extraSig.stage, label: extraSig.stage, state: 'red', owner, red: [extraSig.id], unmeasured: [] };
        const res = issueCouncilRx(root, home, boardIdOf(context), policy, st, extraSig.id, g, acting, io);
        if (res.opened) {
          ownRxOpened.push(res.opened.id);
          if (extraSig.capacity) ownCapacityBound = true;
        }
      }
      if (!orders.some(o => o.stage === targetStage.id)) orders.push(opened
        ? { stage: targetStage.id, action: opened.action, owner: opened.owner, due: opened.due }
        : { stage: targetStage.id, action: 'no action', reason: folded || 'No eligible owner for this signal' });
      const sig = policy.signals.find(s => s.id === signalId);
      return { outcome: 'ok', acts, orders, opened: opened?.id ?? '', own_rx_opened: ownRxOpened, folded: folded ?? '', signal: signalId, owner: targetStage.owner ?? '', capacity_bound: (!!sig?.capacity && !!(opened || folded)) || ownCapacityBound };
    }
    if (op === 'capacity') {
      if (acting && context.outputs.prescribe?.capacity_bound) {
        const sigName = String(context.outputs.prescribe?.signal ?? 'capacity');
        io.post(root, `council:triad:${g.at}:${sigName}`, 'GUARDIAN',
          `[COS 파이프라인 회의 · 3인방 용량 요청] ${sigName} 단계 용량 증설/복구 요청 (stage-capacity)`, 'request');
      }
      return { outcome: 'ok', lines: context.input?.vars?.readingsFile ? ['sim: capacity door not called'] : io.capacity(root, new Date(g.at)) };
    }
    if (op === 'minutes') {
      const p = context.outputs.prescribe ?? {};
      // COUNCIL-MUST-DECIDE: the same front red `same_red_decide` meetings in a row is one chair line on THIS meeting,
      // whether or not the graph opened an Rx (a tie whose cause node could not choose still decides).
      const prior = priorMeetings(root);
      // COUNCIL-DECIDE-ACTING-BODY: the live owner-body walk (io.actingBody · a sim meeting keeps the declared owner)
      // ladder seats past the owner (COS · OP) hold an Rx but never act on one — the walk passes through them, never names them
      const decision = chairDecision(policy, g.table, prior, g.at, context.input?.vars?.readingsFile ? undefined : io.actingBody?.(root, new Date(g.at), policy.ladder.slice(1)));
      const red = redLineOf(g.table);
      const state = readState(root);
      const verified = new Set(Array.isArray(context.outputs.review?.verified) ? context.outputs.review.verified.map(String) : []);
      const last = prior.at(-1);
      const priorRx = last?.prescribed ? state.rx.find(r => r.id === last.prescribed) : undefined;
      const openNow = priorRx
        ? priorRx.status === 'open' && !verified.has(priorRx.id)
        : (!!last?.prescribed && !verified.has(last.prescribed) && red !== '' && (last.red ?? '') === red);
      if (decision?.kind === 'blocked') {
        io.post(root, `council:undecided:${red}:${new Date(g.at).toISOString().slice(0, 13)}`, decision.cardTo!,
          `[COS pipeline council · cannot decide] ${decision.line}`, 'decision');
      }
      let prescribed = typeof p.opened === 'string' && p.opened ? p.opened : '';
      if (!prescribed && typeof p.folded === 'string' && p.folded.startsWith('council:')) {
        const foldedId = p.folded.slice('council:'.length);
        const existing = state.rx.find(r => r.id === foldedId && r.status === 'open');
        if (existing) prescribed = existing.id;
      }
      if (!prescribed && decision?.kind === 'decided') {
        const existing = state.rx.find(r => r.status === 'open' && r.stage === decision.stage);
        if (existing) {
          prescribed = existing.id;
        } else {
          const target = g.table.find(s => s.id === decision.stage);
          if (target) {
            const { opened } = issueCouncilRx(root, home, boardIdOf(context), policy, { ...target, owner: decision.owner }, decision.signal, g, acting, io);
            prescribed = opened?.id ?? '';
          }
        }
      }
      const activeRx = prescribed ? state.rx.find(r => r.id === prescribed) : undefined;
      const priorLine = priorResultLine(prior, openNow);
      const coverage = closeAgenda(root, ADDRESS, new Date(g.at).toISOString(), g.pipeline, (p.orders ?? []) as Parameters<typeof closeAgenda>[4],
        g.table.filter(s => s.state === 'red').map(s => s.id));
      const acts = (p.acts ?? []) as Act[], history = readActs(home).filter(h => h.act.at < new Date(g.at).toISOString());
      const org = policy.acts && g.pipeline ? organisational(history, g.pipeline as ActBoard, policy.acts) : [];
      const page = policy.acts && g.pipeline ? councilPage(g.pipeline as ActBoard, priorBoard(root), acts, history.filter(h => h.act.at === history.at(-1)?.act.at), org) : '';
      for (const stage of org) io.post(root, `council:org:${stage}:${new Date(g.at).toISOString().slice(0, 10)}`, 'OP',
        `[${policy.meeting.chair} pipeline council] The ${stage} stage did not get better in ${policy.acts!.org_after} meetings. Decide its owner, role or target.\n${page}`, 'decision');
      const row = { ...coverage, numbers: g.numbers, pipeline: g.pipeline, at: new Date(g.at).toISOString(), chair: policy.meeting.chair, recorder: ADDRESS, executed: acting, cannot_tell: g.cannot_tell ?? '', acts: p.acts ?? [], page, line: `${priorLine ? priorLine + ' | ' : ''}${minutesLine(g.table, decision)}\n${coverage.failures.line}`, table: g.table,
        unreadable: g.unreadable, prescribed, folded: p.folded ?? '', signal: (typeof p.signal === 'string' && p.signal) ? p.signal : decision?.signal ?? '',
        owner: (activeRx?.holder && activeRx.holder.trim()) ? activeRx.holder : ((typeof p.owner === 'string' && p.owner) ? p.owner : decision?.owner ?? ''),
        red, prior: priorLine, decision: decision?.line ?? '', decision_kind: decision?.kind ?? '',
        verified: context.outputs.review?.verified ?? [], stepped: (context.outputs.review?.cards as unknown[] | undefined)?.length ?? 0,
        capacity: context.outputs.capacity?.lines ?? null, board: boardIdOf(context), core4: context.outputs.core4?.line ?? null };
      append(join(home, 'minutes.jsonl'), row);
      try { rmSync(meetingDir(root, context), { recursive: true, force: true }); } catch { /* the next board step prunes old meetings */ }
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ ...coverage, numbers: g.numbers, at: row.at, line: row.line, prescribed: row.prescribed, folded: row.folded, red, decision: row.decision }));
      return { outcome: 'ok', minutes: row.line, prescribed: row.prescribed, decision: row.decision, decision_kind: row.decision_kind };
    }
    throw new Error(`pipeline council: unknown operation ${op}`);
  } finally { release(); }
}

/** 20 minutes after an act, on its own tick: read the stage again and write what came of it. No act due = nothing is measured. */
async function checkStep(root: string, home: string, io: Io, policy: CouncilPolicy, sim: boolean) {
  writeFileSync(join(home, 'checked.json'), JSON.stringify({ at: new Date(io.now()).toISOString() })); // the trigger's goal
  const p = policy.acts, now = io.now(), open = readActs(home).filter(h => !h.result);
  if (!p || !open.length || !io.acts) return { outcome: 'ok', open: 0, checked: 0 };
  const due = open.filter(h => now >= Date.parse(h.act.checkAt)).map(h => Date.parse(h.act.checkAt));
  let board = readLatestTable(root, now, 24 * 60);
  if (due.length && (!board || Date.parse(board.at) < Math.max(...due)))
    board = stageCapacityTick(root, now, liveCouncilIo.landTarget(), { ...liveCouncilIo.doctorBase(root), output: sim ? undefined : io.output });
  const doors = board && io.acts?.(root, now);
  const done = doors ? checkActs(home, board, p, doors, now) : [];
  if (doors && due.length) await (await import('../flow-council/levers.js')).tune(root, now, 30 * 60_000, undefined, undefined, { stage: null });
  return { outcome: 'ok', open: open.length, checked: done.length, results: done };
}

/** The table of the meeting before this one. */
function priorBoard(root: string): ActBoard | null {
  try { return (tailRows(join(councilHome(root), 'minutes.jsonl'), 1_000_000).at(-1)?.pipeline ?? null) as ActBoard | null; } catch { return null; }
}

/** The board snapshot this meeting judged on (the re-read one when the graph re-read it) · '' = no board node ran. */
function boardIdOf(context: Context): string {
  return String((context.outputs['board-recheck'] as Record<string, unknown> | undefined)?.id ?? (context.outputs.board as Record<string, unknown> | undefined)?.id ?? '');
}

interface BoardCtx { input?: { vars?: { stateRoot?: string; boardInputsFile?: string } } }
/** board: read the whole board once · board-recheck: read it whole again and keep only what both reads saw (the snapshot ⊕ the core
 *  four's cards are written here) · sim seam: vars.boardInputsFile = [first, second] BoardInputs (the rest is the same code). */
async function boardStep(op: 'board' | 'board-recheck', context: Context, root: string) {
  const b = await import('../../coordination/board.js');
  const bl = await import('../../coordination/board-live.js');
  const policy = bl.loadCore4Policy();
  const vars = (context as BoardCtx & { input?: { vars?: { readingsFile?: string } } }).input?.vars;
  const file = vars?.boardInputsFile;
  // a sim meeting without a board file never reads the live world (the readings file replaced the live sources)
  if (!file && vars?.readingsFile) return { outcome: 'ok', id: '', judgement: 0, measurable: 0, line: 'sim: no board file' };
  const sim = file ? JSON.parse(readFileSync(file, 'utf8')) as [import('../../coordination/board.js').BoardInputs, import('../../coordination/board.js').BoardInputs] : null;
  const readOnce = async (i: 0 | 1) => b.foldBoard(sim ? sim[i] : await bl.liveBoardInputs({ stateRoot: root, seatState: seatStateRoot(), now: new Date(), policy }));
  const home = meetingDir(root, context); touchMeeting(root, context);
  if (op === 'board') pruneMeetings(root, Date.now());
  if (op === 'board') {
    const first = await readOnce(0);
    writeFileSync(join(home, 'board-first.json'), JSON.stringify(first));
    const judgement = first.contradictions.filter(c => b.JUDGEMENT_KINDS.has(c.kind)).length;
    if (!judgement) {   // nothing to confirm — this read is the meeting's board
      const tick = b.core4Council(first, policy, []);
      pinMeetingBoard(root, context, first, tick);
      bl.writeBoard(root, { board: first, tick, confirmed: [], transient: [] }, sim ? {} : bl.core4Agents(policy));
    }
    return { outcome: 'ok', id: first.id, judgement, measurable: first.measurable ? 1 : 0, line: first.line };
  }
  const first = JSON.parse(readFileSync(join(home, 'board-first.json'), 'utf8')) as import('../../coordination/board.js').Board;
  const r = b.recheckBoard(first, await readOnce(1));
  const tick = b.core4Council(r.board, policy, r.confirmed);
  pinMeetingBoard(root, context, r.board, tick);
  bl.writeBoard(root, { board: r.board, tick, confirmed: r.confirmed, transient: r.transient }, sim ? {} : bl.core4Agents(policy));
  return { outcome: 'ok', id: r.board.id, first: first.id, confirmed: r.confirmed.length, transient: r.transient.length, measurable: r.board.measurable ? 1 : 0, line: r.board.line };
}

/** The meeting's own board (#47072 r1 m4 · r1b): one directory per meeting (graph run id) — a second meeting that starts while this
 *  one is between nodes writes its own directory, and a detached `eln fed board --write` writes cos/board/board.json, never these. */
export const meetingDir = (root: string, context: { runId?: string }): string =>
  join(councilHome(root), 'meetings', String(context.runId ?? 'local').replace(/[^A-Za-z0-9._-]/gu, '_') || 'local');
/** A meeting that died between nodes leaves its directory. Every node of a meeting touches it (touchMeeting) — only a directory no node
 *  touched for longer than the meeting's own life (the graph's failure.goal_deadline_min × max_attempts, read from the graph file ·
 *  #47072 r1c should ①) is removed: a meeting still running keeps its pinned board. */
function pruneMeetings(root: string, nowMs: number) {
  const dir = join(councilHome(root), 'meetings');
  const lifeMs = meetingLifeMs();
  if (lifeMs === null) return;   // unknown life = never prune (a leftover costs a few KB; a lost pin costs a meeting)
  try { for (const d of readdirSync(dir)) { const p = join(dir, d); if (nowMs - statSync(p).mtimeMs > lifeMs) rmSync(p, { recursive: true, force: true }); } } catch { /* none yet */ }
}
function meetingLifeMs(): number | null {
  try {
    const g = readGraphFile(join(REPO, 'graphs', 'triggers', 'pipeline-council.yaml')) as { loop?: { failure?: { goal_deadline_min?: number; max_attempts?: number; backoff_sec?: number[] } } };
    const f = g.loop?.failure; if (!f?.goal_deadline_min || !f.max_attempts) return null;
    // every attempt to its deadline ⊕ every backoff, twice over (a margin, not a guess at a live meeting)
    return 2 * (f.goal_deadline_min * 60_000 * f.max_attempts + (f.backoff_sec ?? []).reduce((a, b) => a + b * 1000, 0));
  } catch { return null; }
}
function touchMeeting(root: string, context: { runId?: string }) {
  const d = meetingDir(root, context); mkdirSync(d, { recursive: true });
  const t = new Date(); try { utimesSync(d, t, t); } catch { /* observation */ }
}
const meetingBoardPath = (root: string, context: { runId?: string }) => join(meetingDir(root, context), 'meeting-board.json');
function pinMeetingBoard(root: string, context: { runId?: string }, board: import('../../coordination/board.js').Board, tick: import('../../coordination/board.js').Core4Tick) {
  const path = meetingBoardPath(root, context);
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify({ id: board.id, core4: tick }));
  renameSync(`${path}.${process.pid}.tmp`, path);
}

/** core4: the four organs' shares of the meeting's board → core4.jsonl rows (each with the board id). No mail: the shared state is
 *  the organ's board card (loop-agents/<agent>/board-card.json · written by the board step) — the organ reads it on its own tick. */
function core4Step(context: Context, root: string) {
  const want = boardIdOf(context);
  if (!want) return { outcome: 'ok', rows: 0, line: 'no board this meeting' };
  touchMeeting(root, context);
  const path = meetingBoardPath(root, context);
  if (!existsSync(path)) return { outcome: 'fail', rows: 0, line: `meeting board ${want} missing` };
  const doc = JSON.parse(readFileSync(path, 'utf8')) as { id: string; core4?: import('../../coordination/board.js').Core4Tick };
  const tick = doc.core4;
  // a board that is not the one this meeting read is a failure, never an empty success
  if (!tick || doc.id !== want || tick.board !== want) return { outcome: 'fail', rows: 0, line: `meeting board ${doc.id} ≠ ${want}` };
  const home = councilHome(root);
  for (const r of [...tick.rows, ...tick.escalations]) append(join(home, 'core4.jsonl'), r);
  return { outcome: 'ok', rows: tick.rows.length, escalations: tick.escalations.length, conflicts: tick.conflicts.length, first: tick.first?.stage ?? '', line: tick.line };
}


if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!path) throw new Error('pipeline council requires graph context');
    console.log(JSON.stringify(await runCouncilNode(JSON.parse(readFileSync(path, 'utf8')) as Context)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
  process.exit();
}
