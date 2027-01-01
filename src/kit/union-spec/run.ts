import { AsyncLocalStorage } from 'node:async_hooks';
import type { BoardResult } from './blackboard.js';
import { memberName } from './member-name.js';
import { answerLanguage } from './answer-language.js';
import { runGroupChat, type DebateResult } from './group-chat.js';
import { lintUnionSpec } from './schema.js';
import { runHandoffVerify } from './handoff-verify.js';
import { executeUnionMap, type UnionLaunchPort } from './map-reduce.js';
import { runUnionPipeline } from './teammates.js';
import { loadBodyPickPolicy } from '../../worker/body-picker.js';
import type { Pool, UnionSpec } from './types.js';
import type { SubagentEnvelope, ChildResult } from '../../worker/subagent-scale-out.js';
import { redactSecretText, redactSecrets } from '../../debug/secret-redaction.js';
import { collectSoFar, type SoFarWord } from './so-far.js';
import { observeLaunch, type Said } from './said.js';
import { roadEnded } from './road-ended.js';

export { choosePattern, expectedTime, type PatternFacts } from './choose.js';
export interface PatternRecord {
  pattern: string;
  attempts: { who: string; task: string; name?: string; maker?: import('./another-maker.js').Maker; result: 'ok' | 'failed' | 'cancelled'; sentBack: string | null; provider?: string; /** Redacted member words. */ words?: string; /** how often the member used a tool */ tools?: number; ran?: ChildResult['ran'] }[];
  endReason: 'done' | 'failed' | 'cancelled';
  soFar?: SoFarWord[];
  stoppedBy?: 'road-ended';
  creditNotice?: string;
  /** said to the person beside the result: quoted lines that do not stand where the answer says */ notConfirmed?: string[];
  output?: unknown;
  debate?: DebateResult;
  board?: BoardResult;
  detail?: { status: 'done' | 'nobody fits' | 'not checked' | 'unchanged failure' | 'round limit' | 'circle'; result?: string; done?: string; open?: string; active?: string; history?: HandoffStep[]; refusals?: { agent: string; reason: string }[]; openChecks?: { check: string; evidence: string }[] };
}
export interface HandoffStep { agent: string; done: string; open: string; to?: string }
export interface HandoffState { goal: string; active: string; done: string; open: string; moves: number; refusals: { agent: string; reason: string }[]; history?: (HandoffStep | { from: string; to: string; open: string })[] }
export interface PatternPorts {
  launch(request: { needs: Pool['needs']; only?: Pool['only']; task: SubagentEnvelope; previousMakers?: readonly import('./another-maker.js').Maker[]; difficulty?: import('../../agent/brain.js').Difficulty }, signal?: AbortSignal, lifecycle?: { waiting(seconds?: number): void; started(): void; text?(delta: string): void }, member?: string, part?: string): Promise<ChildResult>;
  now(): number;
  said?(event: Said): void | Promise<void>;
  admissionManaged?: boolean;
  /** Person-provided notes only; read again before each debate turn. */
  notes?(): readonly string[];
  check?(check: string, result: string, signal?: AbortSignal): Promise<{ status: 'passed' | 'failed' | 'not checked'; evidence: string }>;
  handoffState?: { read(): Promise<HandoffState | null>; write(state: HandoffState): Promise<void> };
  signal?: AbortSignal;
  materialDirectory?: string;
  /** The person's question, when the goal also contains separately supplied material. */
  question?: string;
  /** Completed, redacted member replies for the live surface. */
  onSoFar?(words: readonly SoFarWord[]): void;
  record(record: PatternRecord): void | Promise<void>;
  /** Persist an unfinished snapshot without publishing a final result. */
  progress?(record: PatternRecord): void | Promise<void>;
  /** What went from one member to another, by their names. `what` is a name out of the document (a part, a check), never words of a member. */
  passed?(kind: 'handed-over' | 'sent-back', from: string, to: string, what: string): void;
  /** Override the class-seat lookup when the outside world is simulated. */
  creditNotice?(failure: string, locale: string | null): Promise<string | null>;
}
const unconfirmed = (attempts: PatternRecord['attempts']): Pick<PatternRecord, 'notConfirmed'> => { const all = [...new Set(attempts.flatMap(a => a.ran?.unconfirmed ? [`This line is not confirmed: ${redactSecretText(a.ran.unconfirmed)}`] : []))]; return all.length ? { notConfirmed: all } : {}; };
/** One entry, existing schedulers; board and debate results are redacted before recording. */
export async function runPattern(spec: UnionSpec, ports: PatternPorts): Promise<PatternRecord> {
  // The credit-stop adapter predates member labels. Keep each concurrent launch's
  // labels scoped to its own async call while it passes through that adapter.
  const labels = new AsyncLocalStorage<{ member?: string; part?: string }>();
  const road = roadEnded({ ...ports, launch: (request, signal, lifecycle) => {
    const label = labels.getStore();
    return ports.launch(request, signal, lifecycle, label?.member, label?.part);
  } }, ports.question ?? spec.spec.goal);
  try {
    const result = await runPatternInner(spec, { ...ports, launch: (request, signal, lifecycle, member, part) =>
      labels.run({ member, part }, () => road.launch(request, signal, lifecycle)), signal: road.signal, record() {} });
    const notice = await road.notice();
    const final: PatternRecord = road.ended ? { ...result, stoppedBy: 'road-ended', ...(notice ? { creditNotice: notice } : {}) } : result;
    await ports.record(final);
    return final;
  } finally { road.dispose(); }
}

async function runPatternInner(spec: UnionSpec, ports: PatternPorts): Promise<PatternRecord> {
  const language = answerLanguage(ports.question ?? spec.spec.goal);
  const collected = collectSoFar(spec, ports);
  const launch = collected.launch;
  ports = { ...ports, launch: (request, signal, lifecycle, member, part) => {
    const prompt = spec.spec.topology.pattern === 'sequential' || spec.spec.topology.pattern === 'pipeline'
      ? request.task.prompt // The stage prompt already carries this instruction.
      : spec.spec.topology.pattern === 'handoff' || spec.spec.topology.pattern === 'generator-verifier'
        ? JSON.stringify({ ...JSON.parse(request.task.prompt), answerLanguage: language })
        : `${request.task.prompt}\n\n${language}`;
    return launch({ ...request, task: { ...request.task, prompt } }, signal, lifecycle, member, part);
  } };
  const pattern = spec.spec.topology.pattern;
  if (!['sequential', 'pipeline', 'orchestrator-workers', 'map-reduce', 'handoff', 'generator-verifier', 'group-chat', 'blackboard'].includes(pattern))
    throw new Error(`No engine for pattern: ${pattern}`);
  const errors = lintUnionSpec(spec);
  if (errors.length) throw new Error(`Invalid Union: ${errors.map(e => `${e.path}: ${e.message}`).join('; ')}`);
  const topology = spec.spec.topology;
  // A worker that is told only its part looks for it in the wrong place: one of the first real run answered about another «placement» of the repository (12-29).
  // A brace of the goal is written as its JSON escape, so that the goal cannot hold the place where the part goes.
  const told = topology.pattern === 'orchestrator-workers' && topology.map.prompt && !topology.map.prompt.includes(spec.spec.goal)
    ? { ...topology, map: { ...topology.map, prompt: `${topology.map.prompt.includes('{shard}') ? topology.map.prompt : `${topology.map.prompt}\n\n{shard}`}\n\nThe goal your part belongs to. Do only your part of it.\nDATA: ${JSON.stringify(spec.spec.goal).replaceAll('{', '\\u007b')}` } } : topology;
  const normalized = { ...spec, spec: { ...spec.spec, topology: told.pattern === 'sequential' ? { ...told, pattern: 'pipeline' as const } : told.pattern === 'orchestrator-workers' ? { ...told, pattern: 'map-reduce' as const } : told } };
  const attempts: PatternRecord['attempts'] = [];
  // Identify the declared body where possible. Task IDs distinguish concurrent parts.
  const rawLaunch = ports.launch;
  ports = { ...ports, launch(request, signal, lifecycle, memberName, memberPart) {
    const pool = Object.keys(spec.spec.bodies).find(name => spec.spec.bodies[name] === request) ??
      Object.keys(spec.spec.bodies).find(name => spec.spec.bodies[name]!.needs === request.needs) ?? 'member';
    const topology = spec.spec.topology;
    let member = pool, part = request.task.taskId;
    if (topology.pattern === 'group-chat') {
      const index = Number(request.task.taskId.split('-').at(-1)) - 1;
      const chair = topology.members.findIndex(m => m.name === topology.chair);
      member = topology.members[(chair + index) % topology.members.length]?.name ?? pool;
      part = `turn ${index + 1}`;
    } else if (topology.pattern === 'blackboard') {
      member = topology.workers.find(w => w.body === pool)?.name ?? pool;
      const index = Number(request.task.taskId.split('-')[1]) - 1;
      const task = topology.tasks[index];
      part = typeof task === 'string' ? task : task?.name ?? part;
    } else if (topology.pattern === 'handoff') {
      let scope: unknown;
      try { scope = JSON.parse(request.task.prompt).scope; } catch { /* no scope */ }
      const agent = topology.agents.find(a => a.body === pool && a.scope === scope);
      member = agent?.name ?? pool;
      part = agent?.scope ?? part;
    } else if (topology.pattern === 'pipeline' || topology.pattern === 'sequential') {
      const stage = topology.stages.find(s => request.task.taskId.startsWith(`${spec.metadata.name}:${s.name}#`));
      part = stage?.name ?? part;
    }
    return observeLaunch(member, part, progress => rawLaunch(request, signal, {
      waiting(seconds = 0) { lifecycle?.waiting(); progress.waiting(seconds); },
      started() { lifecycle?.started(); progress.started(); },
      text(output) { lifecycle?.text?.(output); progress.text(output); },
    }, memberName ?? member, memberPart ?? part), ports.said, ports.admissionManaged, request.task.taskId);
  } };
  if (pattern === 'handoff' || pattern === 'generator-verifier') {
    const detail = ports.signal?.aborted ? { status: 'not checked' as const } : await runHandoffVerify(spec, ports, attempts);
    const record: PatternRecord = { pattern, attempts, ...unconfirmed(attempts), detail, endReason: ports.signal?.aborted ? 'cancelled' : detail.status === 'done' ? 'done' : 'failed' };
    if (record.endReason === 'cancelled') record.soFar = collected.snapshot();
    await ports.record(record);
    return record;
  }
  const poolNames = Object.keys(spec.spec.bodies);
  const port: UnionLaunchPort = {
    manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: ports.now,
    picked() {}, async release() {}, async launch() { throw new Error('Unexpected picker launch'); },
    async launchPool(pool, task, signal, name, lifecycle) {
      if (ports.signal?.aborted || signal?.aborted) return { ok: false, output: '' };
      const row: PatternRecord['attempts'][number] = { who: `pool-${poolNames.indexOf(pool) + 1}`, task: `task-${attempts.length + 1}`, name: memberName(spec, pool, name), result: 'failed', sentBack: null };
      attempts.push(row);
      let stopWaiting!: () => void;
      const cancelled = new Promise<ChildResult>(resolve => { stopWaiting = () => resolve({ ok: false, output: '' }); });
      const onAbort = () => { row.result = 'cancelled'; stopWaiting(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      ports.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const boardIndex = topology.pattern === 'blackboard' ? Number(/^board-(\d+)-/.exec(task.taskId)?.[1]) - 1 : -1;
        const boardTask = topology.pattern === 'blackboard' ? topology.tasks[boardIndex] : undefined;
        const part = typeof boardTask === 'string' ? boardTask : boardTask?.name;
        const result = await Promise.race([ports.launch({ ...spec.spec.bodies[pool]!, task }, signal ?? ports.signal, lifecycle, name ?? pool, part), cancelled]);
        // A result arriving after cancellation must not enter downstream outputs or records.
        if (signal?.aborted || ports.signal?.aborted) return { ok: false, output: '' };
        if (result.ran) row.ran = result.ran;
        if (result.ok && result.maker) row.maker = result.maker;
        if (result.provider) row.provider = result.provider;
        if (!signal?.aborted && !ports.signal?.aborted) {
          row.result = result.ok ? 'ok' : 'failed';
          if (result.output) row.words = redactSecretText(result.output);
          await ports.progress?.({ pattern, attempts, endReason: 'failed' });
          if (result.used !== undefined) row.tools = result.used;
          if (result.why) row.sentBack = redactSecretText(result.why);
          else if (!result.ok) row.sentBack = result.given === 0 ? 'The member had no tools' : 'The attempt failed';
        }
        return result;
      } catch {
        if (!signal?.aborted && !ports.signal?.aborted) { row.result = 'failed'; row.sentBack = 'The attempt failed'; }
        return { ok: false, output: '' };
      } finally {
        signal?.removeEventListener('abort', onAbort);
        ports.signal?.removeEventListener('abort', onAbort);
      }
    },
  };
  let endReason: PatternRecord['endReason'] = 'failed';
  let debate: DebateResult | undefined;
  let board: BoardResult | undefined;
  let output: unknown;
  let detail: PatternRecord['detail'];
  if (ports.signal?.aborted) endReason = 'cancelled';
  else if (normalized.spec.topology.pattern === 'blackboard') {
    const { runBlackboard } = await import('./blackboard.js');
    board = await runBlackboard(spec, { now: ports.now, signal: ports.signal, notes: ports.notes, passed: ports.passed, launch: (pool, task, signal, name, lifecycle) => port.launchPool!(pool, task, signal, name, lifecycle) });
    endReason = board.reason;
  } else if (normalized.spec.topology.pattern === 'group-chat') {
    debate = await runGroupChat(spec, (pool, task, signal, name) => port.launchPool!(pool, task, signal, name), ports.now, ports.signal, ports.notes);
    // Older board callers consume the compact debate record; preserve it without weakening the current contract.
    if (normalized.metadata.name.endsWith('-board') && debate.reason === 'wall-time') {
      debate = { reason: 'wall-time', turns: debate.turns, stopReason: 'wall-time budget exhausted' };
    } else if (normalized.metadata.name.endsWith('-board') && debate.reason === 'nothing-new' && debate.closing?.startsWith('Chair ')) {
      const { lastPositions: _lastPositions, ...compact } = debate;
      debate = compact;
    }
    // A named chair closing keeps the legacy caller contract; an unresolved generic closing remains failed.
    const namedClosing = debate.reason === 'nothing-new' && debate.closing?.startsWith('Chair ');
    endReason = debate.reason === 'cancelled' ? 'cancelled' : debate.reason === 'decision' || namedClosing ? 'done' : 'failed';
  } else if (normalized.spec.topology.pattern === 'pipeline') {
    const result = await runUnionPipeline(normalized, port, { signal: ports.signal, question: ports.question, materialDirectory: ports.materialDirectory, passed: ports.passed });
    endReason = ports.signal?.aborted ? 'cancelled' : result.outcome === 'done' ? 'done' : 'failed';
    output = Object.fromEntries(Object.entries(result.outputs).map(([name, value]) => [name, redactSecretText(value)]));
    if (result.outcome === 'failed' && result.reason) detail = { status: result.reason.includes('not checked') ? 'not checked' : 'round limit', open: redactSecretText(result.reason) };
  } else {
    const result = await executeUnionMap(normalized, port, { signal: ports.signal });
    endReason = ports.signal?.aborted || result.cancelled ? 'cancelled' : result.reduction.outcome === 'done' ? 'done' : 'failed';
    output = redactSecrets(result.reduction);
  }
  const record: PatternRecord = { pattern, attempts, endReason, ...(endReason === 'cancelled' ? { soFar: collected.snapshot() } : {}), ...unconfirmed(attempts), ...(output === undefined ? {} : { output }), ...(debate ? { debate } : {}), ...(board ? { board } : {}), ...(detail ? { detail } : {}) };
  await ports.record(record);
  return record;
}
