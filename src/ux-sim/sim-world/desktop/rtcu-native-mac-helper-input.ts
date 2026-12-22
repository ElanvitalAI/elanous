// RTCU-NATIVE-MAC-HELPER-INPUT — test universe: a scripted line child that answers `apply` / `release` with the Swift
// helper's decisions (apps/desktop/native/mac-hand/Sources/ElanousHand/Input.swift) drives the real chain
// launchNativeHand('darwin') → macGateBackend (behind computerUseExecutionGate) → lineHelper('macos').apply →
// createNativeComputerUseHost (screen ledger rows ⊕ ActionOutcome).
// C1: gate open · one click → applied (ledger begin → applied) · keydown then release names the held key.
// E1: gate closed → the helper is never asked · Secure Input → key refused · a point outside the bound window ·
//     a password field · the user's own input mid-way → stop via user-input ⊕ user-input nack ⊕ applied-unknown ·
//     a failed post after some input → applied-unknown retry false.
// No real helper, no CGEvent, no AX action, no network. The real Swift process is proven in
// apps/desktop/src/mac-hand-helper.process.test.ts on its fake input seam. Real input waits for a dedicated VM / account.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { supervisedStep } from './rtcu-native-execute-through-gate.js';
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import {
  launchNativeHand, lineHelper, startHandSession, type HandEngineOptions, type LineChild, type NativeHandHelper, type StopVia,
} from '../../../../apps/desktop/src/computer-use-engine.js';
import {
  createNativeComputerUseHost, type NativeBrainSession, type NativeInputBackend, type ScreenLedgerRow,
} from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import type { ExecutionGateParts } from '../../../graph-runner/capability-providers/computer-use-execution-gate.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
import { replayBrain, settle } from './rtcu-native-input-engine.js';

type Fields = Record<string, unknown>;
const APP = 'com.apple.TextEdit';
const PID = 4242; // 출처: #47774 fake app pid (Boundary.swift FakeAX)
/** Seeded mutations that must turn the scene RED. */
export type MacInputMutation =
  | 'gate-bypass'          // the backend asks the helper although the execution gate is closed
  | 'secure-unchecked'     // the helper types while Secure Event Input is on
  | 'user-input-ignored';  // the helper keeps typing through the user's own key

export interface InputScript {
  /** [x, y, w, h] of the one bound window. */
  window: [number, number, number, number];
  secureInput?: boolean;
  focus?: 'plain' | 'secure';
  /** Post number n fails (a partial input when n > 0). */
  failAt?: number;
  /** Before post number n a key that is not ours arrives. */
  userAt?: number;
  mutation?: MacInputMutation;
}

/** A child that speaks the helper's line protocol with Input.swift's apply decisions (and nothing posted anywhere). */
export function scriptedInputChild(script: InputScript) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const ops: string[] = [];
  const posted: string[] = [];
  let held: string[] = [];
  const write = (value: Fields) => setImmediate(() => stdout.write(JSON.stringify(value) + '\n'));
  const [wx, wy, ww, wh] = script.window;
  const inside = (x: number, y: number) => x >= wx && y >= wy && x < wx + ww && y < wy + wh;
  const binding = () => ({ app: APP, pid: PID, startedAt: '2026-12-18T00:00:00.000Z', windows: [script.window], frontmost: true });
  const out = (status: string, via: string, count: number, reason?: string): Fields =>
    ({ status, via, posted: count, retry: status === 'not-started', ...(reason ? { reason } : {}) });
  function apply(cmd: Fields): Fields {
    const verb = String(cmd.verb);
    if (cmd.mode !== 'background' && cmd.mode !== 'drive') return out('not-started', 'none', 0, 'dry-run');
    const points = [[cmd.x, cmd.y], [cmd.x2, cmd.y2]].filter(([x, y]) => typeof x === 'number' && typeof y === 'number') as number[][];
    if (points.some(([x, y]) => !inside(x!, y!))) return out('not-started', 'none', 0, 'off_target_window');
    const keyboard = ['type', 'key', 'hotkey', 'keydown', 'keyup'].includes(verb);
    if (keyboard && script.secureInput && script.mutation !== 'secure-unchecked') return out('not-started', 'none', 0, 'secure_input_active');
    if (keyboard && script.focus === 'secure') return out('not-started', 'none', 0, 'secure_field');
    const events = verb === 'type' ? [...String(cmd.text)].flatMap(ch => [`down:${ch}`, `up:${ch}`])
      : verb === 'keydown' ? [`hold:key:${String(cmd.keys)}`] : ['down:mouse', 'up:mouse'];
    let count = 0;
    for (const event of events) {
      if (script.userAt === count) {
        write({ event: 'stop', via: 'user-input' });
        if (script.mutation !== 'user-input-ignored') return out(count ? 'applied-unknown' : 'not-started', 'cgevent-pid', count, 'user-input');
      }
      if (script.failAt === count) return count ? out('applied-unknown', 'cgevent-pid', count, 'post_failed') : out('not-started', 'none', 0, 'post_failed');
      posted.push(event);
      if (event.startsWith('hold:')) held.push(event.slice(5));
      count += 1;
    }
    return out('applied', 'cgevent-pid', count);
  }
  function reply(request: Fields): Fields {
    switch (request.op) {
      case 'bind': case 'refresh': return binding();
      case 'identity': return { teamIdentifier: 'TEAM1', signed: true };
      case 'secure': return { secure: false, why: [] };
      case 'watch': return { watching: true };
      case 'apply': return apply(request.cmd as Fields);
      case 'release': { const names = held; held = []; return { released: names }; }
      default: return { error: 'bad_command' };
    }
  }
  stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const request = JSON.parse(line) as Fields;
      ops.push(String(request.op));
      write({ ...reply(request), id: request.id });
    }
  });
  const child: LineChild = { stdin, stdout, kill: () => {}, on: () => {} };
  return { child, ops, posted, event: (via: string) => write({ event: 'stop', via }) };
}

const openParts = (): ExecutionGateParts => ({ ledger: { canWrite: () => true }, supervisor: {}, inputEngine: {} });

/** launchNativeHand('darwin') with the scripted child as the helper binary; `parts` absent = the gate stays closed. */
async function launch(script: ReturnType<typeof scriptedInputChild>, parts?: () => ExecutionGateParts, mutation?: MacInputMutation,
  helper: NativeHandHelper = lineHelper('macos', script.child)) {
  const launched = await launchNativeHand('darwin', 'TEAM1', undefined, {
    macHand: { packaged: false, env: { NODE_ENV: 'test', ELANOUS_MAC_HAND_PATH: '/fixture/elanous-hand' }, exists: () => true },
    spawnMac: () => helper,
    // Mutation hook: a backend wired without the gate (every part present whatever the host has).
    executionParts: mutation === 'gate-bypass' ? openParts : parts,
  });
  return launched;
}

/** The real native host (ledger rows ⊕ ActionOutcome) over a backend, in an execution mode. */
async function hostSession(backend: NativeInputBackend, rows: ScreenLedgerRow[]) {
  const brain = { revision: 'r', protocolVersion: 1, created: null, targetApp: APP, confirmations: true, capture: 'app',
    commands: async () => [], close: async () => {} } as NativeBrainSession;
  const host = createNativeComputerUseHost({
    gateway: { key: '', baseUrl: 'http://127.0.0.1:1', model: 'fixture' }, policy: { timeoutMs: 1000, pollMs: 10 },
    brain: async () => brain, backend, ledger: { append: row => { rows.push(row); } },
    // Each fake desktop has its own hand lease; the default root is this computer's real one.
    leaseRoot: mkdtempSync(join(tmpdir(), 'mac-hand-lease-')),
  });
  const session = await host.bind({ data: { mode: 'background' } }, new AbortController().signal);
  return { execute: (command: { cmd_id: string; line: string }, signal: AbortSignal) =>
    supervisedStep(session, command, signal, 'background') };
}

export async function runMacHelperInputScene(seed: () => number, mutation?: MacInputMutation,
  record: (kind: string, data: Fields) => void = () => {}): Promise<SimWorldScenarioOutcome> {
  const origin = Math.floor(seed() * 200);
  const window: [number, number, number, number] = [origin, origin, 640, 480];
  const at = { x: origin + 100, y: origin + 100 };
  const outside = { x: origin + 900, y: origin + 10 };
  const checks: [string, unknown, unknown][] = [];
  const same = (label: string, actual: unknown, expected: unknown) => checks.push([label, actual, expected]);
  const pick = (reply: unknown) => {
    const row = reply as Fields;
    return { status: row.status, retry: row.retry, ...(row.reason ? { reason: row.reason } : {}) };
  };
  const applies = (ops: string[]) => ops.filter(op => op === 'apply').length;

  // C1 · gate open: one click goes helper → host → ledger begin ⊕ applied, outcome applied (retry false).
  {
    const script = scriptedInputChild({ window, mutation });
    const { backend } = await launch(script, openParts, mutation);
    const rows: ScreenLedgerRow[] = [];
    const session = await hostSession(backend, rows);
    const reply = await session.execute({ cmd_id: 'c1', line: `click ${at.x} ${at.y}` }, new AbortController().signal);
    record('desktop.mac-hand.input.applied', { status: (reply as Fields).status, phases: rows.map(row => row.phase) });
    same('gate open: one click applied', [pick(reply), rows.map(row => row.phase), applies(script.ops), [...script.posted]],
      [{ status: 'applied', retry: false }, ['begin', 'applied'], 1, ['down:mouse', 'up:mouse']]);
    // keydown (not a supervisor verb: straight to the backend) leaves shift held; release lets go of it and names it.
    await backend.apply({ cmdId: 'c2', line: 'keydown shift', verb: 'keydown', mode: 'background', targetApp: APP },
      new AbortController().signal);
    same('release names the held key', [await backend.release!(), await backend.release!()], [['key:shift'], []]);
  }

  // E1 · gate closed (no screen ledger / supervisor / input engine): the helper is never asked, nothing applied.
  {
    const script = scriptedInputChild({ window, mutation });
    const { backend } = await launch(script, undefined, mutation);
    const rows: ScreenLedgerRow[] = [];
    const reply = await (await hostSession(backend, rows)).execute({ cmd_id: 'g1', line: `click ${at.x} ${at.y}` }, new AbortController().signal);
    same('gate closed: helper apply 0', [applies(script.ops), script.posted, pick(reply).status], [0, [], 'not-applied']);
  }

  // E1 · refusals before any input: Secure Input (keys) · outside the bound window · a password field.
  {
    const refusal = async (options: Partial<InputScript>, line: string) => {
      const script = scriptedInputChild({ window, mutation, ...options });
      const { backend } = await launch(script, openParts, mutation);
      const reply = await (await hostSession(backend, [])).execute({ cmd_id: 'e1', line }, new AbortController().signal);
      return [pick(reply), script.posted.length];
    };
    same('Secure Input refuses keys', await refusal({ secureInput: true }, 'type hello'),
      [{ status: 'not-applied', retry: true, reason: 'secure_input_active' }, 0]);
    same('outside the bound window refused', await refusal({}, `click ${outside.x} ${outside.y}`),
      [{ status: 'not-applied', retry: true, reason: 'off_target_window' }, 0]);
    same('password field refused', await refusal({ focus: 'secure' }, 'type hunter2'),
      [{ status: 'not-applied', retry: true, reason: 'secure_field' }, 0]);
  }

  // E1 · a failed post after some input → applied-unknown, never retried, and the host stops the session.
  {
    const script = scriptedInputChild({ window, mutation, failAt: 3 });
    const { backend } = await launch(script, openParts, mutation);
    const session = await hostSession(backend, []);
    const reply = await session.execute({ cmd_id: 'p1', line: 'type hello' }, new AbortController().signal);
    const after = await session.execute({ cmd_id: 'p2', line: `click ${at.x} ${at.y}` }, new AbortController().signal);
    same('partial input → applied-unknown, then fail closed', [pick(reply), pick(after).status, script.posted.length],
      [{ status: 'applied-unknown', retry: false, reason: 'post_failed' }, 'failed', 3]);
  }

  // E1 · the user's own key mid-way: the helper reports stop via user-input, the engine nacks with scope user-input,
  // and the apply that was cut short is applied-unknown (retry false).
  {
    const script = scriptedInputChild({ window, mutation, userAt: 4 });
    const helper = lineHelper('macos', script.child);
    const brain = replayBrain();
    const stops: StopVia[] = [];
    const engine = { targetApp: APP, identity: { app: 'TEAM1', helper: 'TEAM1' }, helper, brain: brain.link,
      backend: { name: 'mac-helper', apply: async () => ({ ok: false }), release: () => helper.release!() },
      record: (kind: string, data: Fields) => { if (kind === 'hand.stop') stops.push(data.via as StopVia); } } as HandEngineOptions;
    const started = await startHandSession(engine);
    const { backend } = await launch(script, openParts, mutation, helper);
    const reply = await (await hostSession(backend, [])).execute({ cmd_id: 'u1', line: 'type hello' }, new AbortController().signal);
    await settle();
    same('user input stops', [started.ok, stops, brain.ofType('computer.input.nack').map(row => (row.data as Fields).scope), pick(reply)],
      [true, ['user-input'], ['user-input'], { status: 'applied-unknown', retry: false, reason: 'user-input' }]);
  }

  const failed = checks.filter(([, actual, expected]) => !isDeepStrictEqual(actual, expected));
  if (failed.length) {
    const [label, actual, expected] = failed[0]!;
    return simWorldFailure(`${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`, label);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-MAC-HELPER-INPUT',
  title: 'macOS hand helper input: applied only behind the gate, Secure Input / off-window / password refused, user input stops, partial input applied-unknown',
  async run(ctx) {
    ctx.recorder.event('desktop.mac-hand.input.scene', { universe: 'test', helper: 'scripted-line-child' });
    return runMacHelperInputScene(ctx.random, undefined, (kind, data) => ctx.recorder.event(kind, data));
  },
}];
