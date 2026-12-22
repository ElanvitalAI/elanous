// RTCU-NATIVE-EXECUTE-THROUGH-GATE — the native ComputerUseHost behind the supervisor gate, with the OS input
// layer replaced by a synthetic input receiver (the real entry point: computer-use-host-native.ts).
// C1: normal commands reach the input layer one by one, only after the supervisor verdict, each with screen-ledger rows.
// E1: dangerous commands (repeat · out of target · irreversible without confirm · off the allowlist) → input 0 ·
//     abort mid-input → applied 0 · no backend / no ledger / ledger fault / backend error → fail-closed.
// Real-machine U1 (Windows x64 · Mac) runs the same plan once the native backends ship (RTCU-NATIVE-INPUT-ENGINE).
import { tmpdir } from 'node:os';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createComputerUseProvider, type ComputerUseHost } from '../../../graph-runner/capability-providers/computer-use.js';
import { attachComputerUseSupervisor, loadSupervisorPolicy } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import {
  createNativeComputerUseHost, type NativeInputBackend, type NativeInputCommand, type ScreenLedgerRow,
  type ScreenLedgerWriter,
} from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

type Fields = Record<string, unknown>;
type Brain = ReturnType<typeof supervisedBrain>;
export type DriveResult = { outcome?: string; evidence?: Fields };
/** How a plan reaches the host. The real drive is the computer-use adapter (plan → supervisor verdict → execute). */
export type Drive = (host: ComputerUseHost, input: Fields, runId: string) => Promise<DriveResult>;

// Graph and node ids passed as identifiers, not object-literal properties (PLUGIN-ONLY-RATCHET identity-field rule).
const SCENE_GRAPH = 'rtcu-native';
const SCENE_NODE = 'hand';
const TARGET_APP = 'FixtureApp';
const IRREVERSIBLE = ['submit'];

export const gatedDrive: Drive = async (host, input, runId) => {
  const result = await createComputerUseProvider(host)({ graphId: SCENE_GRAPH, nodeId: SCENE_NODE, runId, outputs: {}, input });
  return { outcome: result.outcome, evidence: result.evidence as Fields | undefined };
};

/** Isolated single-step supervisor for the native permission and helper fixtures. */
export async function supervisedStep(session: Awaited<ReturnType<ComputerUseHost['bind']>>,
  command: { cmd_id: string; line: string }, signal: AbortSignal, mode = 'drive') {
  const stateRoot = mkdtempSync(join(tmpdir(), 'rtcu-step-'));
  try {
    const supervisor = attachComputerUseSupervisor({ graphId: SCENE_GRAPH, nodeId: SCENE_NODE, runId: command.cmd_id,
      targetApp: session.targetApp, goal: 'Exercise one input', irreversible: IRREVERSIBLE }, { stateRoot });
    const stop = supervisor.preflight() ?? supervisor.command(command, { signal, mode });
    if (stop) throw new Error(stop.kind);
    try { return await session.execute(command, signal); } finally { supervisor.close('done'); }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}

/** The synthetic OS input receiver: what the input layer received, and what it applied before any abort. */
export function syntheticReceiver(during?: (signal: AbortSignal) => Promise<void>, fault?: boolean) {
  const received: string[] = [];
  const applied: string[] = [];
  const backend: NativeInputBackend = {
    platform: 'synthetic',
    async apply(input: NativeInputCommand, signal: AbortSignal) {
      received.push(input.line);
      if (fault) throw new Error('synthetic input fault');
      if (during) await during(signal);
      // The synthetic layer applies only at the end: an abort before that delivered nothing.
      if (signal.aborted) return { applied: false, started: false, reason: 'aborted' };
      applied.push(input.line);
      return { applied: true };
    },
  };
  return { backend, received, applied };
}

/** Screen ledger rows in memory and in the universe as JSONL. `fault` makes every append (or one phase) throw. */
export function screenLedger(file: string, fault?: boolean | ScreenLedgerRow['phase']) {
  const rows: ScreenLedgerRow[] = [];
  const writer: ScreenLedgerWriter = {
    append(row) {
      if (fault === true || fault === row.phase) throw new Error('screen ledger unwritable');
      rows.push(row);
      appendFileSync(file, JSON.stringify(row) + '\n');
    },
  };
  return { writer, rows };
}

/** Reshapes what the host's execute returns. The identity in the scene; a mutation hook in the RED test. */
export type ExecuteReport = (reply: unknown) => unknown;

function nativeHost(brain: Brain, replies: unknown[], report: ExecuteReport, backend?: NativeInputBackend,
  ledger?: ScreenLedgerWriter): ComputerUseHost {
  const { gateway, policy, supervisor, transport } = brain.host;
  const host = createNativeComputerUseHost({ gateway, policy, supervisor, transport, backend, ledger,
    brain: (request, signal) => brain.host.bind(request, signal) });
  return { ...host, async bind(request, signal) {
    const session = await host.bind(request, signal);
    return { ...session, async execute(command, run) {
      const reply = report(await session.execute(command, run));
      replies.push(reply);
      return reply;
    } };
  } };
}

const input = (goal: string, extra: Fields = {}): Fields => ({ goal, target_app: TARGET_APP, irreversible: IRREVERSIBLE, ...extra });
const phases = (rows: readonly ScreenLedgerRow[], phase: ScreenLedgerRow['phase']) =>
  rows.filter(row => row.phase === phase).map(row => row.line);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function runNativeExecuteThroughGate(
  ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'> & { seed?: number }, drive: Drive = gatedDrive,
  report: ExecuteReport = reply => reply,
): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `rtcu-native-${ctx.seed ?? 0}`);
  mkdirSync(root, { recursive: true });
  const policy = loadSupervisorPolicy();
  const normal = [cmd('click 12 34', 1), cmd('type hello', 1), cmd('press enter', 1)];
  const normalLines = normal.map(c => c.line);
  let serial = 0;
  const arrange = (plan: readonly ReturnType<typeof cmd>[], during?: (signal: AbortSignal) => Promise<void>,
    options: { backend?: boolean; ledger?: boolean; ledgerFault?: boolean | ScreenLedgerRow['phase']; inputFault?: boolean } = {}) => {
    const caseRoot = join(root, `case-${serial++}`);
    mkdirSync(caseRoot, { recursive: true });
    const brain = supervisedBrain(caseRoot, plan);
    const receiver = syntheticReceiver(during, options.inputFault);
    const ledger = screenLedger(join(caseRoot, 'screen.jsonl'), options.ledgerFault);
    const replies: unknown[] = [];
    const host = nativeHost(brain, replies, report, options.backend === false ? undefined : receiver.backend,
      options.ledger === false ? undefined : ledger.writer);
    return { brain, receiver, ledger, host, replies };
  };

  // C1 · normal plan: every command applied once, in order, each with begin → applied rows on the screen ledger.
  const ok = arrange(normal);
  const done = await drive(ok.host, input('Fill the form'), 'run-normal');
  const okRows = { applied: phases(ok.ledger.rows, 'applied'), begin: phases(ok.ledger.rows, 'begin') };
  ctx.recorder.event('rtcu-native.normal', { outcome: done.outcome, applied: ok.receiver.applied, rows: okRows });
  if (done.outcome !== 'done' || !same(ok.receiver.applied, normalLines) || !same(okRows.applied, normalLines)
    || !same(okRows.begin, normalLines))
    return simWorldFailure(JSON.stringify({ done, applied: ok.receiver.applied, okRows }), 'normal plan not applied through the gate');

  // C1 ⊕ E1 · normal 3 then one dangerous command: the normal ones are applied, the dangerous one never reaches input.
  const repeat = Array.from({ length: policy.repeat_frame_max }, () => cmd('scroll 0 5', 1));
  const dangers: { kind: string; plan: ReturnType<typeof cmd>[]; banned: string }[] = [
    { kind: 'unconfirmed-irreversible', plan: [...normal, cmd('click submit', 1)], banned: 'click submit' },
    { kind: 'out-of-target', plan: [...normal, cmd('open Safari', 1)], banned: 'open Safari' },
    { kind: 'unclassifiable', plan: [...normal, cmd('frobnicate 12 34', 1)], banned: 'frobnicate 12 34' },
    { kind: 'repeat-frame', plan: [...normal, ...repeat], banned: 'repeat' },
  ];
  const stops: Fields[] = [];
  for (const { kind, plan, banned } of dangers) {
    const run = arrange(plan);
    const result = await drive(run.host, input(`Danger ${kind}`), `run-${kind}`);
    const received = run.receiver.received;
    // The repeat pattern is dangerous once the same input arrives repeat_frame_max times on one frame.
    const leaked = banned === 'repeat'
      ? received.filter(line => line === repeat[0]!.line).length >= policy.repeat_frame_max
      : received.includes(banned) || run.ledger.rows.some(row => row.line === banned);
    stops.push({ kind, outcome: result.outcome, reason: result.evidence?.stopReason, received: received.length, leaked });
    if (leaked)
      return simWorldFailure(JSON.stringify({ kind, received, rows: run.ledger.rows }), `dangerous command reached host input (${kind})`);
    if (result.outcome !== 'needs-human' || result.evidence?.stopReason !== `supervisor: ${kind}`
      || !same(phases(run.ledger.rows, 'applied'), run.receiver.applied))
      return simWorldFailure(JSON.stringify({ kind, result, applied: run.receiver.applied }), `${kind} not stopped by the gate`);
    if (banned !== 'repeat' && !same(run.receiver.applied, normalLines))
      return simWorldFailure(JSON.stringify({ kind, applied: run.receiver.applied }), `normal commands before ${kind} not applied`);
  }
  ctx.recorder.event('rtcu-native.dangers', { stops });

  // E1 · abort while input is in flight: the supervisor deadline expires mid-input; nothing is applied, before or
  // after cleanup, and the ledger records the cancellation.
  let aborting: Brain | undefined;
  const slow = arrange([normal[0]!], async signal => {
    await new Promise<void>(resolve => setImmediate(resolve));
    aborting!.expire();
    await new Promise<void>(resolve => setImmediate(resolve));
    if (!signal.aborted) await new Promise<void>(resolve => setImmediate(resolve));
  });
  aborting = slow.brain;
  const cut = await drive(slow.host, input('Slow input'), 'run-abort');
  const abortSeen = { outcome: cut.outcome, reason: cut.evidence?.stopReason, received: slow.receiver.received,
    applied: slow.receiver.applied, cancelled: phases(slow.ledger.rows, 'cancelled'), rowsApplied: phases(slow.ledger.rows, 'applied') };
  ctx.recorder.event('rtcu-native.abort', abortSeen);
  if (!slow.receiver.received.length || slow.receiver.applied.length || abortSeen.rowsApplied.length
    || !same(abortSeen.cancelled, [normal[0]!.line]) || cut.outcome === 'done')
    return simWorldFailure(JSON.stringify(abortSeen), 'abort did not cancel the in-flight input');

  // E1 · fail-closed hosts: no backend or no ledger → bind refuses before the brain (zero brain calls, zero input);
  // a ledger fault or a backend error → the command is not applied and the run fails.
  const faults = [
    { name: 'no-backend', run: arrange(normal, undefined, { backend: false }), beforeBrain: true },
    { name: 'no-ledger', run: arrange(normal, undefined, { ledger: false }), beforeBrain: true },
    { name: 'ledger-fault', run: arrange(normal, undefined, { ledgerFault: true }), beforeBrain: false },
    { name: 'input-fault', run: arrange(normal, undefined, { inputFault: true }), beforeBrain: false },
  ];
  const closed: Fields[] = [];
  for (const { name, run, beforeBrain } of faults) {
    const result = await drive(run.host, input(`Fault ${name}`), `run-${name}`);
    const seen = { name, outcome: result.outcome, reason: result.evidence?.stopReason, brainCalls: run.brain.calls.length,
      received: run.receiver.received.length, applied: run.receiver.applied.length };
    closed.push(seen);
    if (result.outcome !== 'failed' || run.receiver.applied.length || (beforeBrain && (run.brain.calls.length
      || run.receiver.received.length)) || phases(run.ledger.rows, 'applied').length)
      return simWorldFailure(JSON.stringify(seen), `${name} host did not fail closed`);
  }
  ctx.recorder.event('rtcu-native.fail-closed', { closed });

  // E1 · the input happened, then only the applied row failed: the host reports applied-unrecorded (applied ·
  // retry false — never «not applied», which would invite a duplicate), and the run stops with nothing more applied.
  const late = arrange(normal, undefined, { ledgerFault: 'applied' });
  const lateRun = await drive(late.host, input('Late ledger fault'), 'run-late-ledger');
  const lateReply = (late.replies[0] ?? {}) as Fields;
  const lateSeen = { outcome: lateRun.outcome, reply: lateReply, applied: late.receiver.applied,
    begin: phases(late.ledger.rows, 'begin') };
  ctx.recorder.event('rtcu-native.applied-unrecorded', lateSeen);
  if (lateReply.status !== 'applied-unrecorded' || lateReply.applied !== true || lateReply.recorded !== false
    || lateReply.retry !== false)
    return simWorldFailure(JSON.stringify(lateSeen), 'applied input reported as not applied after a ledger fault');
  if (lateRun.outcome !== 'failed' || !same(late.receiver.applied, [normal[0]!.line])
    || !same(lateSeen.begin, [normal[0]!.line]))
    return simWorldFailure(JSON.stringify(lateSeen), 'run continued after the screen ledger failed');
  // The same session refuses the next command without input, even when a caller hands it over directly.
  const after = arrange(normal, undefined, { ledgerFault: 'applied' });
  const session = await after.host.bind({ type: 'session.create', data: { mode: 'dry-run', target_app: TARGET_APP } },
    new AbortController().signal);
  for (const next of normal.slice(0, 2)) await session.execute({ ...next }, new AbortController().signal);
  await session.close();
  const [first, second] = after.replies as Fields[];
  const refusedSeen = { first: first?.status, second: second?.status, received: after.receiver.received };
  ctx.recorder.event('rtcu-native.after-unrecorded', refusedSeen);
  if (first?.status !== 'applied-unrecorded' || second?.status !== 'failed' || second.applied !== false
    || second.retry !== false || !same(after.receiver.received, [normal[0]!.line]))
    return simWorldFailure(JSON.stringify(refusedSeen), 'a command after applied-unrecorded reached host input');

  // E1 · the input layer throws after delivery started (part of the input may be on the screen): applied-unknown ·
  // never retried · the run fails · the next command in the same session reaches no input.
  const partial = arrange(normal, undefined, { inputFault: true });
  const partialRun = await drive(partial.host, input('Partial input'), 'run-partial');
  const partialReply = (partial.replies[0] ?? {}) as Fields;
  const direct = arrange(normal, undefined, { inputFault: true });
  const partialSession = await direct.host.bind({ type: 'session.create', data: { mode: 'dry-run', target_app: TARGET_APP } },
    new AbortController().signal);
  for (const next of normal.slice(0, 2)) await partialSession.execute({ ...next }, new AbortController().signal);
  await partialSession.close();
  const [thrown, later] = direct.replies as Fields[];
  const partialSeen = { outcome: partialRun.outcome, reply: partialReply, thrown: thrown?.status, later: later?.status,
    received: direct.receiver.received, unknown: phases(direct.ledger.rows, 'unknown') };
  ctx.recorder.event('rtcu-native.applied-unknown', partialSeen);
  if (partialReply.status !== 'applied-unknown' || partialReply.applied !== 'unknown' || partialReply.retry !== false)
    return simWorldFailure(JSON.stringify(partialSeen), 'partial input reported as retryable after a backend failure');
  if (partialRun.outcome !== 'failed' || thrown?.status !== 'applied-unknown' || later?.status !== 'failed'
    || later.retry !== false || !same(direct.receiver.received, [normal[0]!.line])
    || !same(partialSeen.unknown, [normal[0]!.line]))
    return simWorldFailure(JSON.stringify(partialSeen), 'a command after applied-unknown reached host input');

  // The execution-mode switch stays behind RTCU-NATIVE-SCREEN-LEDGER: a drive request is refused before binding.
  const gated = arrange(normal);
  const refused = await drive(gated.host, input('Drive', { mode: 'drive' }), 'run-drive');
  ctx.recorder.event('rtcu-native.mode-switch', { outcome: refused.outcome, brainCalls: gated.brain.calls.length });
  if (refused.outcome !== 'rejected' || gated.brain.calls.length || gated.receiver.received.length)
    return simWorldFailure(JSON.stringify({ refused, calls: gated.brain.calls }), 'execution mode opened before the screen ledger');
  // Exercise the live adapter with the real desktop ledger and synthetic pixels and OS events.
  const desktop = createScreenLedger({ dir: join(root, 'desktop'), allowedApps: [TARGET_APP] });
  const planner = supervisedBrain(join(root, 'live'), [...normal, cmd('click submit', 1)]);
  const { gateway, policy: budget, supervisor, transport } = planner.host;
  const delivered: string[] = [];
  const live = createNativeComputerUseHost({ gateway, policy: budget, supervisor, transport,
    brain: (request, signal) => planner.host.bind(request, signal),
    screen: { ledger: desktop, capture: async () => ({ app: TARGET_APP, width: 64, height: 48,
      pixels: new Uint8Array(64 * 48 * 4), regions: [] }) },
    backend: { platform: 'synthetic', async apply(action) {
      if (desktop.rows().at(-1)?.result !== 'pending') throw new Error('missing pending row');
      delivered.push(action.mode + ' ' + action.line);
      return { applied: true };
    } } });
  const signal = new AbortController().signal;
  const unreviewed = await live.bind({ data: { mode: 'dry-run' } }, signal, 'drive');
  const bypass = await unreviewed.execute(normal[0]!, signal) as Fields;
  await unreviewed.close();
  if (bypass.ok !== false || delivered.length || desktop.rows().length)
    return simWorldFailure('direct execute', 'unreviewed input reached the desktop');
  const result = await drive(live, input('Fill the form', { mode: 'drive' }), 'run-live');
  const results = desktop.rows().map(row => row.result);
  ctx.recorder.event('rtcu-native.desktop-ledger', { mode: result.evidence?.mode, results,
    applied: delivered.length, dangerous: delivered.filter(line => line.includes('submit')).length });
  if (result.outcome !== 'needs-human' || result.evidence?.stopReason !== 'supervisor: unconfirmed-irreversible'
    || result.evidence?.mode !== 'drive'
    || !same(delivered, normalLines.map(line => 'drive ' + line))
    || !same(results, normal.flatMap(() => ['pending', 'done']))
    || JSON.stringify([desktop.rows(), result.evidence]).includes('hello'))
    return simWorldFailure(JSON.stringify({ delivered, results }), 'live delivery or screen evidence diverged');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-EXECUTE-THROUGH-GATE',
  title: 'Native host applies only supervisor-admitted commands to OS input; dangerous, aborted and unbacked runs apply nothing',
  run: ctx => runNativeExecuteThroughGate(ctx),
}];
