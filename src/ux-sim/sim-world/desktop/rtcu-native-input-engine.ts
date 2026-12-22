// RTCU-NATIVE-INPUT-ENGINE — test universe: a fake native hand helper (Windows UIA shape) ⊕ a recorded
// replay brain drive the real engine through dry-run → background → stop, plus the E1 edges as synthetic
// events. No real input, no frame and no network: the backend and the brain are in-memory.
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../../../test/fixtures/freefall-protocol.v1.json';
import {
  EXECUTION_CLOSED, launchNativeHand, lineHelper, startHandSession, macosPendingHelper,
  type BrainLink, type HandElement, type HandEngineOptions, type NativeHandHelper, type HandInputBackend, type Rect, type StopVia,
} from '../../../../apps/desktop/src/computer-use-engine.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

type Fields = Record<string, unknown>;
export const FIXTURE_APP = 'FixtureApp';
export const SECRET_VALUE = 'fixture-secret-value';
const fullSchema = new Ajv2020({ strict: false }).compile(schema);
export const fixtureValid = (value: unknown) => fullSchema(value) === true;

export interface FakeHandOptions {
  watch?: boolean; secure?: boolean; frontmost?: boolean;
  /** Synthetic latency: awaited inside bind / refresh before they answer. */
  beforeBind?: () => Promise<void> | void;
  beforeRefresh?: () => Promise<void> | void;
}
export function fakeHand(window: Rect, options: FakeHandOptions = {}) {
  const log: string[] = [];
  let onStop: ((via: StopVia) => void) | null = null;
  const binding = { app: FIXTURE_APP, pid: 4242, startedAt: '2026-12-18T00:00:00.000Z', windows: [window], frontmost: options.frontmost ?? true };
  const [x, y] = window;
  const elements: HandElement[] = [
    { role: 'button', title: 'Save', enabled: true, x: x + 4, y: y + 4, w: 40, h: 20 },
    { role: 'edit', title: 'Password', secure: true, value: SECRET_VALUE, x: x + 4, y: y + 30, w: 120, h: 20 },
    { role: 'edit', title: 'Name', value: 'visible', enabled: true, x: x + 4, y: y + 56, w: 120, h: 20 },
    { role: 'button', title: 'Beyond', enabled: true, x: x + 4000, y: y + 4, w: 40, h: 20 },
  ];
  const helper: NativeHandHelper = {
    platform: 'windows',
    async bind(app) { log.push('bind'); await options.beforeBind?.(); return app === FIXTURE_APP ? binding : { error: 'no_target_app' }; },
    async refresh() { log.push('refresh'); await options.beforeRefresh?.(); return binding; },
    async elements() { log.push('elements'); return elements; },
    async secureDesktop() { return options.secure ?? false; },
    async watchStop(listener) { onStop = listener; return options.watch ?? true; },
    async dispose() { log.push('dispose'); },
  };
  return { helper, log, press: (via: StopVia) => onStop?.(via) };
}

/**
 * Records every apply. A line starting with keydown holds its key; a «wait» line blocks until stop aborts it;
 * a «slow» line yields a few turns so a second batch can arrive meanwhile.
 */
export function fakeBackend(onWait: () => void = () => {}) {
  const applied: string[] = [];
  const held = new Set<string>();
  const backend: HandInputBackend = {
    name: 'fake-backend',
    async apply(cmd, signal) {
      const line = String(cmd.line);
      applied.push(String(cmd.cmd_id));
      if (line.startsWith('keydown ')) held.add(line.split(' ')[1]);
      if (line.includes('slow')) await settle();
      if (line.startsWith('mouse_move') && line.includes('wait')) {
        onWait();
        await new Promise<void>(resolve => signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve()));
      }
      if (cmd.cmd_id === undefined) return { ok: false, error: 'undefined command' };
      return { ok: true, via: 'fake-backend' };
    },
    async release() { const keys = [...held]; held.clear(); return keys; },
  };
  return { backend, applied };
}

/** Replays recorded brain envelopes; keeps every client envelope that went out. */
export function replayBrain() {
  const sent: Fields[] = [];
  let deliver: ((text: string) => void) | null = null;
  // Same latch as connectLoopbackBrain: a close before onClose is delivered at registration.
  let isClosed = false;
  const closers: (() => void)[] = [];
  const shut = () => { if (!isClosed) { isClosed = true; for (const listener of closers.splice(0)) listener(); } };
  const link: BrainLink = {
    send: text => { sent.push(JSON.parse(text) as Fields); },
    onMessage: listener => { deliver = listener; },
    onClose: listener => { if (isClosed) listener(); else closers.push(listener); },
    close: shut,
  };
  let count = 0;
  const envelope = (type: string, data: Fields, extra: Fields = {}) => {
    count += 1;
    return JSON.stringify({ type, id: 'rec-' + count, session: 's-replay', ts: count, data, ...extra });
  };
  return {
    link, sent,
    play: (type: string, data: Fields, extra: Fields = {}) => deliver?.(envelope(type, data, extra)),
    drop: shut,
    ofType: (type: string) => sent.filter(row => row.type === type),
  };
}

const SETTLE_TURNS = Array.from({ length: 32 });
export async function settle() {
  for (const _ of SETTLE_TURNS) await new Promise<void>(resolve => setImmediate(resolve));
}

export function engineOptions(parts: Pick<HandEngineOptions, 'helper' | 'backend' | 'brain'>, extra: Partial<HandEngineOptions> = {}): HandEngineOptions {
  return { targetApp: FIXTURE_APP, identity: { app: 'signer-a', helper: 'signer-a' }, ...parts, ...extra };
}
const openGate = () => ({ open: true, reason: 'test universe fake backend' });
const granted = () => ({ uia: true, input: true });

function results(brain: ReturnType<typeof replayBrain>) {
  return brain.ofType('computer.command.results').flatMap(row => ((row.data as Fields).results as Fields[]))
    .map(row => [row.cmd_id, row.ok ? 'ok' : row.error]);
}

export async function runInputEngineScene(seed: () => number): Promise<SimWorldScenarioOutcome> {
  const events: [string, Fields][] = [];
  const record = (kind: string, data: Fields) => { events.push([kind, data]); };
  const origin = Math.floor(seed() * 200);
  const window: Rect = [origin, origin, 640, 480];
  const inX = origin + 100;
  const outX = origin + 900;
  const checks: [string, unknown, unknown][] = [];
  const same = (label: string, actual: unknown, expected: unknown) => checks.push([label, actual, expected]);

  // U1 · dry-run: plan only, refuse off-target lines, never call the backend.
  {
    const hand = fakeHand(window);
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link }, { record }));
    same('dry-run starts', started.ok, true);
    if (!started.ok) return simWorldFailure('dry-run session refused: ' + started.reason, 'start-refused');
    brain.play('session.created', { session: 's-replay', brain: 'replay/1' });
    const table = await started.session.publishElements(1);
    brain.play('computer.commands', { cmds: [
      { cmd_id: 'c1', line: `click ${inX} ${inX}`, mode: 'dry-run' },
      { cmd_id: 'c2', line: `click ${outX} ${inX}`, mode: 'dry-run' },
      { cmd_id: 'c3', line: 'type hello' },
      { cmd_id: 'c4', line: 'press #1', element: { table: String(table), n: 1 } },
      { cmd_id: 'c5', line: 'press #9', element: { table: String(table), n: 9 } },
      { cmd_id: 'c6', line: `click ${inX} ${inX}`, mode: 'drive' },
      { cmd_id: 'c9', line: 'click #3', element: { table: String(table), n: 3 } },
      { cmd_id: 'c10', line: 'wiggle #1', element: { table: String(table), n: 1 } },
    ] });
    await settle();
    same('dry-run results', results(brain), [['c1', 'ok'], ['c2', 'off_target_window'], ['c3', 'ok'], ['c4', 'ok'],
      ['c5', 'off_target_element'], ['c6', 'bad_command'], ['c9', 'off_target_window'], ['c10', 'bad_command']]);
    same('dry-run applies nothing', applied, []);
    const tableSent = brain.ofType('ax.elements');
    same('password row and value never leave the client', JSON.stringify(tableSent).includes(SECRET_VALUE) || JSON.stringify(tableSent).includes('Password'), false);
    same('session.create advertises dry-run only', (brain.ofType('session.create')[0]?.data as Fields | undefined)?.modes, ['dry-run']);
    // E1 · unknown protocol field → rejected, nothing runs.
    brain.play('computer.commands', { cmds: [{ cmd_id: 'c7', line: `click ${inX} ${inX}` }], surprise: true });
    brain.play('computer.commands', { cmds: [{ cmd_id: 'c8', line: `click ${inX} ${inX}` }] }, { extra: 'field' });
    await settle();
    same('unknown fields rejected', results(brain).map(([id]) => id).filter(id => id === 'c7' || id === 'c8'), []);
    brain.play('confirm.request', { confirm_id: 'k1', summary: 'press return (send)', countdown_s: 60 });
    same('confirmation denied by default', brain.ofType('confirm.reply').map(row => row.data), [{ confirm_id: 'k1', approved: false }]);
    same('every client envelope passes freefall-protocol.v1', brain.sent.filter(row => !fixtureValid(row)).map(row => row.type), []);
  }

  // C1 · execution refused without a stop watch, permission rows, the ledger gate or the same signer.
  async function refusal(extra: Partial<HandEngineOptions>, hand = fakeHand(window)) {
    const { backend } = fakeBackend();
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link }, { record, ...extra }));
    return started.ok ? 'started' : [started.reason, brain.sent.length === 0 ? 'silent' : 'spoke'].join(':');
  }
  same('no stop watch in dry-run → refuse', await refusal({}, fakeHand(window, { watch: false })), 'stop-watch-unavailable:silent');
  same('no stop watch → refuse', await refusal({ mode: 'background', permissions: granted, executionGate: openGate }, fakeHand(window, { watch: false })),
    'stop-watch-unavailable:silent');
  same('no permission rows → refuse', await refusal({ mode: 'background', executionGate: openGate }), 'permission-unverified:silent');
  same('default gate → refuse', await refusal({ mode: 'drive', permissions: granted }), 'execution-closed:silent');
  same('gate reason', events.some(([kind, data]) => kind === 'hand.start.refused' && data.detail === EXECUTION_CLOSED), true);
  same('signer mismatch → refuse', await refusal({ identity: { app: 'signer-a', helper: 'signer-b' } }), 'identity-mismatch:silent');
  same('secure desktop → needs human', await refusal({}, fakeHand(window, { secure: true })), 'needs-human-secure-desktop:silent');
  {
    const { backend } = fakeBackend();
    const brain = replayBrain();
    const mac = await startHandSession(engineOptions({ helper: macosPendingHelper, backend, brain: brain.link }, { record }));
    same('macOS helper pending → refuse', mac.ok ? 'started' : mac.reason, 'no_target_app');
  }

  // The running helper's identity wins over a stale launch hint.
  for (const signer of ['signer-b', null]) {
    const hand = fakeHand(window);
    const launched = await launchNativeHand('darwin', 'TEAMAAAAAA', 'TEAMAAAAAA', {
      macHand: { packaged: true, resourcesPath: 'Fixture.app/Contents/Resources', env: {}, exists: () => true },
      verifyMacCode: async () => {},
      spawnMac: () => ({ ...hand.helper, platform: 'macos', signer: async () => signer }),
    });
    same('running signer ' + signer, await refusal({ helper: launched.helper, identity: launched.identity,
      mode: 'background', permissions: granted, executionGate: openGate }, hand),
      signer ? 'identity-mismatch:silent' : 'identity-unverified:silent');
    same('identity checked before binding', hand.log, []);
  }

  // A watch acknowledgement can race an already latched process exit or a stop event.
  for (const mode of ['dry-run', 'background'] as const) {
    const options = { mode, permissions: granted, executionGate: openGate };
    const exited = fakeHand(window);
    exited.helper.onExit = listener => listener();
    same(mode + ': exit before startup', await refusal(options, exited), 'stop-watch-unavailable:silent');
    const stopped = fakeHand(window);
    stopped.helper.watchStop = async listener => { listener('hotkey'); return true; };
    same(mode + ': stop during watch', await refusal(options, stopped), 'stop-watch-unavailable:silent');
  }

  // Identical windows and focus do not prove this is still the bound process.
  for (const change of [{ pid: 4243 }, { startedAt: 'restarted' }, { app: 'Replacement' }]) {
    const hand = fakeHand(window);
    const refresh = hand.helper.refresh;
    hand.helper.refresh = async () => ({ ...await refresh(), ...change });
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    brain.play('computer.commands', { cmds: [
      { cmd_id: 'point', line: `click ${inX} ${inX}` }, { cmd_id: 'key', line: 'type hi' },
    ] });
    await settle();
    same('refuse changed ' + Object.keys(change)[0], [results(brain), applied, started.ok && started.session.binding.app],
      [[['point', 'stale_target'], ['key', 'stale_target']], [], FIXTURE_APP]);
  }

  // U1 · background (fake backend only) → user Esc twice → stop event.
  {
    const hand = fakeHand(window);
    const { backend, applied } = fakeBackend(() => hand.press('escape-twice'));
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    same('background starts with every guard', started.ok, true);
    brain.play('session.created', { session: 's-replay', brain: 'replay/1' });
    brain.play('computer.commands', { cmds: [
      { cmd_id: 'b1', line: 'keydown shift', mode: 'background' },
      { cmd_id: 'b2', line: `mouse_move ${inX} ${inX} wait`, mode: 'background' },
      { cmd_id: 'b3', line: `click ${inX} ${inX}`, mode: 'background' },
      { cmd_id: 'b4', line: `click ${outX} ${outX}`, mode: 'background' },
    ] });
    await settle();
    same('applied before stop', applied, ['b1', 'b2']);
    same('stop discards the rest and releases held keys', brain.ofType('computer.input.nack').map(row => row.data),
      [{ scope: 'escape', cmd_ids: ['b2', 'b3'], released: ['shift'] }]);
    same('off-target refused even in background', results(brain), [['b4', 'off_target_window'], ['b1', 'ok']]);
    brain.play('computer.commands', { cmds: [{ cmd_id: 'b5', line: `click ${inX} ${inX}`, mode: 'background' }] });
    await settle();
    same('after stop nothing more runs', applied, ['b1', 'b2']);
    same('background envelopes pass freefall-protocol.v1', brain.sent.filter(row => !fixtureValid(row)).map(row => row.type), []);
  }

  // E1 · brain connection lost → input 0.
  {
    const hand = fakeHand(window);
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    const before = brain.sent.length;
    brain.drop();
    brain.play('computer.commands', { cmds: [{ cmd_id: 'd1', line: `click ${inX} ${inX}`, mode: 'background' }] });
    await settle();
    same('disconnected brain → no input', applied, []);
    same('disconnected brain → nothing sent', brain.sent.length === before, true);
    same('helper disposed on disconnect', hand.log.includes('dispose'), true);
  }

  // E1 · an element reference does not skip the keyboard front check.
  {
    const hand = fakeHand(window, { frontmost: false });
    const { backend } = fakeBackend();
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link }, { record }));
    const table = started.ok ? await started.session.publishElements(1) : null;
    const ref = { table: String(table), n: 1 };
    brain.play('computer.commands', { cmds: [
      { cmd_id: 'f1', line: 'type hi', element: ref },
      { cmd_id: 'f2', line: `click ${outX} ${outX}`, element: ref },
      { cmd_id: 'f3', line: 'click #1', element: ref, target: { x: outX, y: outX } },
      { cmd_id: 'f4', line: 'click #1', element: ref },
    ] });
    await settle();
    same('element path passes the same admission', results(brain),
      [['f1', 'off_target_window'], ['f2', 'off_target_window'], ['f3', 'off_target_window'], ['f4', 'ok']]);
  }

  // E1 · stop while a check is waiting on the helper → no success, nothing queued.
  for (const mode of ['dry-run', 'background'] as const) {
    let pressStop: (via: StopVia) => void = () => {};
    const hand = fakeHand(window, { beforeRefresh: () => { pressStop('escape-twice'); } });
    pressStop = hand.press;
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode, permissions: granted, executionGate: openGate }));
    brain.play('computer.commands', { cmds: [{ cmd_id: 's1', line: `click ${inX} ${inX}`, mode }] });
    await settle();
    same(mode + ': stop during the check wins', [results(brain), applied], [[['s1', 'stopped']], []]);
  }

  // E1 · brain closes while the target is being bound → start refused, nothing sent.
  {
    const brain = replayBrain();
    const hand = fakeHand(window, { beforeBind: () => brain.drop() });
    const { backend } = fakeBackend();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link }, { record }));
    same('close during bind', [started.ok ? 'started' : started.reason, brain.sent], ['brain-closed', []]);
  }

  // E1 · brain lost with a key held → the key is released and no more input.
  {
    const hand = fakeHand(window);
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    brain.play('computer.commands', { cmds: [{ cmd_id: 'h1', line: 'keydown ctrl', mode: 'background' }] });
    await settle();
    brain.drop();
    brain.play('computer.commands', { cmds: [{ cmd_id: 'h2', line: `click ${inX} ${inX}`, mode: 'background' }] });
    await settle();
    same('held key released on disconnect', events.filter(([kind]) => kind === 'hand.brain.closed').map(([, data]) => data.released).at(-1), ['ctrl']);
    same('no input after disconnect', applied, ['h1']);
  }

  // E1 · overlapping batches run one after another and never consume each other's commands.
  {
    const hand = fakeHand(window);
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    brain.play('computer.commands', { cmds: [
      { cmd_id: 'o1', line: `mouse_move ${inX} ${inX} slow`, mode: 'background' },
      { cmd_id: 'o2', line: `click ${inX} ${inX}`, mode: 'background' },
    ] });
    brain.play('computer.commands', { cmds: [{ cmd_id: 'o3', line: `click ${inX} ${inX}`, mode: 'background' }] });
    await settle();
    await settle();
    same('batches serialized', [applied, results(brain)], [['o1', 'o2', 'o3'], [['o1', 'ok'], ['o2', 'ok'], ['o3', 'ok']]]);
  }

  // E1 · the brain closes right after the link is handed over → start refused, nothing sent, no input.
  {
    const brain = replayBrain();
    brain.drop();
    const hand = fakeHand(window);
    const { backend, applied } = fakeBackend();
    const started = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    brain.play('computer.commands', { cmds: [{ cmd_id: 'z1', line: `click ${inX} ${inX}`, mode: 'background' }] });
    await settle();
    same('close before onClose', [started.ok ? 'started' : started.reason, brain.sent, applied], ['brain-closed', [], []]);
  }

  // E1 · a batch whose helper call throws is reported failed and the next batch still runs.
  {
    let failNext = true;
    const hand = fakeHand(window, { beforeRefresh: () => {
      if (failNext) { failNext = false; throw new Error('synthetic helper fault'); }
    } });
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link },
      { record, mode: 'background', permissions: granted, executionGate: openGate }));
    brain.play('computer.commands', { cmds: [{ cmd_id: 'x1', line: `click ${inX} ${inX}`, mode: 'background' }] });
    brain.play('computer.commands', { cmds: [{ cmd_id: 'x2', line: `click ${inX} ${inX}`, mode: 'background' }] });
    await settle();
    same('failed batch reported, next batch runs', [results(brain), applied], [[['x1', 'helper_failed'], ['x2', 'ok']], ['x2']]);
  }

  // E1 · the helper pipe answers each request line on its own (no next line needed) → the session starts.
  {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const ops: string[] = [];
    stdin.on('data', chunk => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const request = JSON.parse(line) as Fields;
        ops.push(String(request.op));
        const reply: Fields = request.op === 'bind' ? { app: FIXTURE_APP, pid: 4242, startedAt: 't', windows: [window], frontmost: true }
          : request.op === 'secure' ? { secure: false } : request.op === 'watch' ? { watching: true } : { error: 'bad_command' };
        stdout.write(JSON.stringify({ ...reply, id: request.id }) + '\n');
      }
    });
    const helper = lineHelper('windows', { stdin, stdout, kill: () => {}, on: () => {} });
    const { backend } = fakeBackend();
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper, backend, brain: brain.link }, { record }));
    same('pipe helper: one line in, one reply out', [started.ok, ops], [true, ['bind', 'secure', 'watch']]);
  }

  const failed = checks.filter(([, actual, expected]) => !isDeepStrictEqual(actual, expected));
  if (failed.length) {
    const [label, actual, expected] = failed[0];
    return simWorldFailure(`${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`, label);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-INPUT-ENGINE',
  title: 'Native hand engine: dry-run plan, target pinning, stop watch and v1 envelopes',
  async run(ctx) {
    ctx.recorder.event('desktop.hand.scene', { universe: 'test', backend: 'fake', brain: 'replay' });
    return runInputEngineScene(ctx.random);
  },
}];
