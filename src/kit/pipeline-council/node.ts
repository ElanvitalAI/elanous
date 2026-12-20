// PIPELINE COUNCIL — the cmd node of graphs/triggers/pipeline-council.yaml (recipe pipeline-council-node · one operation per node).
// The I/O half of src/kit/pipeline-council/index.ts: read the declared sources · persist the council ledger · post the ladder mails ·
// call the COS stage-capacity door (kit/pipeline stageCapacityStep — the existing formal door · GUARDIAN executes the desired row).
// State: <stateRoot>/cos/council/{state.json · rx.jsonl · minutes.jsonl · last-tick.json}.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pipelineBoard, stageCapacityTick } from '../stage-capacity/live.js';
import { closeAgenda, liveCouncilIo } from '../stage-capacity/council-node.js';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { seatStateRoot } from '../../loop-agent/bodies/run-lifecycle-shared.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { spawnElanousBun } from '../../instance/spawn-elanous.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { loadElanLedgerPolicy, rxRow } from '../elan-ledger/index.js';
import {
  chairDecision, evalSignal, foldTable, frontRed, minutesLine, parseCouncilPolicy, prescribe, redLineOf, reviewRx,
  type CouncilPolicy, type CouncilState, type LadderAction, type PriorMeeting, type Readings,
  type SignalVerdict, type SourceSpec, type StageRow,
} from './index.js';

export const ADDRESS = 'COS';
const REPO = resolve(import.meta.dir, '../../..');

export function loadCouncil(root = REPO): { policy: CouncilPolicy; owners: Record<string, string> } {
  const map = parse(readFileSync(join(root, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as { rnr: { domains: Record<string, { A: string }> } };
  const owners = Object.fromEntries(Object.entries(map.rnr.domains).map(([k, v]) => [k, v.A]));
  const { policy, errors } = parseCouncilPolicy(parse(readFileSync(join(root, 'graphs', 'policies', 'pipeline-council.yaml'), 'utf8')), new Set(Object.keys(owners)));
  if (!policy) throw new Error(`pipeline-council policy: ${errors.join(' · ')}`);
  return { policy, owners };
}

export const councilHome = (root: string): string => join(root, 'cos', 'council');
const expand = (path: string, root: string): string => path.replace('{stateRoot}', root).replace('{seatState}', seatStateRoot());

function tailRows(path: string, bytes: number): Record<string, unknown>[] {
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
function priorResultLine(prior: readonly StoredMeeting[], openNow: boolean): string {
  const last = prior.at(-1);
  if (!last) return '';
  const named = typeof last.prescribed === 'string' && last.prescribed !== '';
  const closed = named && !openNow;
  return named ? (closed ? `prior: closed ${last.prescribed}` : `prior: open ${last.prescribed}`) : 'prior: none';
}

export interface Io {
  readSources(policy: CouncilPolicy, root: string, now: number): Promise<Readings>;
  post(root: string, key: string, to: string, body: string, intent: 'request' | 'info' | 'decision'): void;
  capacity(root: string, now: Date): string[];
  now(): number;
}
export const liveIo: Io = {
  readSources,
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
  nodeInput: { operation: string };
  input?: { vars?: { stateRoot?: string; readingsFile?: string } };
  outputs: Record<string, Record<string, unknown> | undefined>;
}
interface Gathered { pipeline: ReturnType<typeof pipelineBoard>; at: number; verdicts: SignalVerdict[]; table: StageRow[]; unreadable: string[] }

/** One meeting step. Every op reads the gather output (the table is measured once per meeting). */
export async function runCouncilNode(context: Context, io: Io = liveIo, loaded = loadCouncil()) {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const { policy, owners } = loaded;
  const op = context.nodeInput.operation;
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
      let pipeline = pipelineBoard(root, now);
      if (!pipeline) {
        const { at, stages } = stageCapacityTick(root, now, liveCouncilIo.landTarget(), liveCouncilIo.doctorBase(root));
        pipeline = { at, stages };
      }
      const reds = new Set([...table.filter(r => r.state === 'red'), ...(pipeline?.stages.filter(s => s.red) ?? [])].map(s => s.id));
      return { outcome: 'ok', at: now, verdicts, table, pipeline, unreadable, red_stages: reds.size,
        front: front?.id ?? '', front_reds: front?.red.length ?? 0, tie: (front?.red.length ?? 0) >= 2 ? 1 : 0, line: minutesLine(table) };
    }
    const g = context.outputs.gather as unknown as Gathered | undefined;
    if (!g) throw new Error('pipeline council: gather output missing');
    if (op === 'review') {
      const state = readState(root);
      const { state: next, actions, autopsy } = reviewRx(state, policy, g.verdicts, g.at);
      writeState(root, next);
      for (const a of actions.filter(x => x.kind === 'mail')) io.post(root, a.key, a.to, a.body, 'request');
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
    if (op === 'prescribe') {
      const front = frontRed(g.table);
      const due = new Date(g.at + policy.meeting.due_min * 60_000).toISOString();
      const orders: Parameters<typeof closeAgenda>[4][number][] = (g.pipeline?.stages ?? []).filter(s => s.red).map(s => {
        io.post(root, `council:stage:${s.id}@${g.pipeline!.at}`, s.owner, `${s.id}: ${s.why}. Use ${s.lever} by ${due}`, 'request');
        return { stage: s.id, owner: s.owner, action: s.lever!, due };
      });
      for (const s of g.table.filter(s => s.state === 'red' && !orders.some(o => o.stage === s.id))) {
        if (s.id !== front?.id) orders.push({ stage: s.id, action: 'no action', reason: !front ? 'No eligible signal for a prescription' : 'Address the first blocking signal before downstream symptoms' });
      }
      if (!front) return { outcome: 'ok', orders, opened: '', capacity_bound: false };
      const choice = String((context.outputs.cause as Record<string, unknown> | undefined)?.choice ?? 'front');
      const signalId = (choice === 'alternate' ? front.red[1] : undefined) ?? front.red[0]!;
      const doctor = readJsonSafe(join(root, 'loop-agents', 'bottleneck-doctor', 'state.json')) as { episodes?: { stage: string; state: string }[] } | null;
      const doctorOpen = (doctor?.episodes ?? []).filter(e => e.state === 'open' || e.state === 'ongoing').map(e => e.stage);
      const { state, opened, folded } = prescribe(readState(root), policy, front, signalId, g.verdicts, doctorOpen, g.at);
      writeState(root, state);
      if (opened) {
        append(join(home, 'rx.jsonl'), { ...rxRow({ id: opened.id, elan: ADDRESS, kpi: opened.signal, symptom: `${opened.stage}:${opened.signal}`, actor: opened.owner,
          door: opened.action, due: opened.due, verify: `probe:council-not-red:${opened.signal}`, succession: policy.ladder.slice(1) }, new Date(g.at), loadElanLedgerPolicy()), stage: opened.stage });
        io.post(root, `council:rx:${opened.id}`, opened.owner,
          `[COS 파이프라인 회의 · 처방] 맨 앞 빨강 단계 = ${front.label} (${opened.signal})\n원인: ${opened.signal} 값 ${JSON.stringify(g.verdicts.find(v => v.id === opened.signal)?.values ?? [])}\n행동: ${opened.action}\n기한: ${opened.due} (다음 회의가 다시 잰다 · 안 줄면 ${policy.ladder.slice(1).join(' → ')})`, 'request');
      }
      if (!orders.some(o => o.stage === front.id)) orders.push(opened
        ? { stage: front.id, action: opened.action, owner: opened.owner, due: opened.due }
        : { stage: front.id, action: 'no action', reason: folded || 'No eligible owner for this signal' });
      const sig = policy.signals.find(s => s.id === signalId);
      return { outcome: 'ok', orders, opened: opened?.id ?? '', folded: folded ?? '', signal: signalId, owner: front.owner ?? '', capacity_bound: !!sig?.capacity && !!(opened || folded) };
    }
    if (op === 'capacity') {
      return { outcome: 'ok', lines: context.input?.vars?.readingsFile ? ['sim: capacity door not called'] : io.capacity(root, new Date(g.at)) };
    }
    if (op === 'minutes') {
      const p = context.outputs.prescribe ?? {};
      // COUNCIL-MUST-DECIDE: the same front red `same_red_decide` meetings in a row is one chair line on THIS meeting,
      // whether or not the graph opened an Rx (a tie whose cause node could not choose still decides).
      const prior = priorMeetings(root);
      const decision = chairDecision(policy, g.table, prior, g.at);
      const red = redLineOf(g.table);
      const openNow = red !== '' && (prior.at(-1)?.red ?? '') === red;
      if (decision?.kind === 'blocked') {
        io.post(root, `council:undecided:${red}:${new Date(g.at).toISOString().slice(0, 13)}`, decision.cardTo!,
          `[COS pipeline council · cannot decide] ${decision.line}`, 'decision');
      }
      const prescribed = (typeof p.opened === 'string' && p.opened) ? p.opened
        : decision?.kind === 'decided' ? `chair:${decision.stage}:${decision.signal}` : '';
      const priorLine = priorResultLine(prior, openNow);
      const coverage = closeAgenda(root, ADDRESS, new Date(g.at).toISOString(), g.pipeline, (p.orders ?? []) as Parameters<typeof closeAgenda>[4],
        g.table.filter(s => s.state === 'red').map(s => s.id));
      const row = { ...coverage, pipeline: g.pipeline, at: new Date(g.at).toISOString(), chair: ADDRESS, line: `${priorLine ? priorLine + ' | ' : ''}${minutesLine(g.table, decision)}`, table: g.table,
        unreadable: g.unreadable, prescribed, folded: p.folded ?? '', signal: (typeof p.signal === 'string' && p.signal) ? p.signal : decision?.signal ?? '',
        owner: (typeof p.owner === 'string' && p.owner) ? p.owner : decision?.owner ?? '',
        red, prior: priorLine, decision: decision?.line ?? '', decision_kind: decision?.kind ?? '',
        verified: context.outputs.review?.verified ?? [], stepped: (context.outputs.review?.cards as unknown[] | undefined)?.length ?? 0,
        capacity: context.outputs.capacity?.lines ?? null };
      append(join(home, 'minutes.jsonl'), row);
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ ...coverage, at: row.at, line: row.line, prescribed: row.prescribed, folded: row.folded, red, decision: row.decision }));
      return { outcome: 'ok', minutes: row.line, prescribed: row.prescribed, decision: row.decision, decision_kind: row.decision_kind };
    }
    throw new Error(`pipeline council: unknown operation ${op}`);
  } finally { release(); }
}

function readJsonSafe(path: string): unknown { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } }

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
