// RTCU-NATIVE-MAC-HELPER-PROTOCOL — test universe: a scripted line child that answers like the Swift helper
// (apps/desktop/native/mac-hand) drives the real lineHelper('macos') ⊕ engine: bind → elements (password
// value 0) → watch → Esc twice stop event, two requests in flight answered by id, helper death = helper-exit,
// tap failure = stop-watch-unavailable, missing helper = refused, the helper's Team ID feeds identityVerdict.
// No real helper, no input, no frame, no network. The real binary's read ops are receipted on mbpo
// (seat-state/OP/evidence/20261218/machelper/protocol-mbpo.log).
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import {
  launchNativeHand, lineHelper, startHandSession, type HandEngineOptions, type LineChild, type NativeHandHelper, type Rect,
} from '../../../../apps/desktop/src/computer-use-engine.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
import { fakeBackend, fixtureValid, replayBrain, settle } from './rtcu-native-input-engine.js';

type Fields = Record<string, unknown>;
export const MAC_APP = 'com.apple.TextEdit';
export const MAC_SECRET = 'mac-fixture-secret';
/** Seeded mutations that must turn the scene RED: replies one id behind · a password row not flagged secure. */
export type MacHelperMutation = 'id-shift' | 'secure-unflagged';

export interface ScriptOptions {
  watching?: boolean;
  stale?: boolean;
  team?: string | null;
  /** Hold replies until flush() and answer them in reverse order (the engine must pair by id, not by order). */
  hold?: boolean;
  mutation?: MacHelperMutation;
}

/** A child process that speaks the helper's line protocol from a script (the Swift helper's reply shapes). */
export function scriptedMacChild(window: Rect, options: ScriptOptions = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const exits = new EventEmitter();
  const ops: string[] = [];
  const held: string[] = [];
  let previousId = 'r0';
  const [x, y] = window;
  const binding = { app: MAC_APP, pid: 5151, startedAt: '2026-12-18T00:00:00.000Z', windows: [window], frontmost: true };
  const password: Fields = options.mutation === 'secure-unflagged'
    ? { role: 'AXTextField', title: 'Password', value: MAC_SECRET, x: x + 4, y: y + 30, w: 120, h: 20 }
    : { role: 'AXTextField', title: 'Password', secure: true, x: x + 4, y: y + 30, w: 120, h: 20 };
  const elements: Fields[] = [
    { role: 'AXButton', title: 'Save', enabled: true, x: x + 4, y: y + 4, w: 40, h: 20 },
    password,
    { role: 'AXTextField', title: 'Name', value: 'visible', enabled: true, x: x + 4, y: y + 56, w: 120, h: 20 },
  ];
  function reply(request: Fields): Fields {
    switch (request.op) {
      case 'bind': return request.app === MAC_APP ? binding : { error: 'no_target_app' };
      case 'refresh': return options.stale ? { error: 'stale_target' } : binding;
      case 'elements': return { elements, truncated: false };
      case 'secure': return { secure: false, why: [] };
      case 'watch': return { watching: options.watching ?? true };
      case 'identity': return { teamIdentifier: options.team ?? null, signed: options.team != null };
      case 'input': return { error: 'dry_run_only' };
      default: return { error: 'bad_command' };
    }
  }
  stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const request = JSON.parse(line) as Fields;
      ops.push(String(request.op));
      const id = options.mutation === 'id-shift' ? previousId : request.id;
      previousId = String(request.id);
      const out = JSON.stringify({ ...reply(request), id }) + '\n';
      if (options.hold) held.unshift(out);
      else setImmediate(() => stdout.write(out));
    }
  });
  const child: LineChild = { stdin, stdout, kill: () => {}, on: (_event, listener) => { exits.on('exit', listener); } };
  return {
    child, ops,
    flush: () => { for (const out of held.splice(0)) stdout.write(out); },
    event: (via: string) => stdout.write(JSON.stringify({ event: 'stop', via }) + '\n'),
    die: () => exits.emit('exit'),
  };
}

const TIMEOUT = Symbol('timeout');
/** A reply that never pairs (wrong id) must surface as RED, not hang the scene. */
async function within<T>(promise: Promise<T>, ms = 1500): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([promise, new Promise<typeof TIMEOUT>(resolve => { timer = setTimeout(() => resolve(TIMEOUT), ms); })]);
  clearTimeout(timer);
  return result;
}

const options = (helper: NativeHandHelper, extra: Partial<HandEngineOptions> = {}) => {
  const { backend, applied } = fakeBackend();
  const brain = replayBrain();
  return { brain, applied, engine: { targetApp: MAC_APP, identity: { app: 'TEAM1', helper: 'TEAM1' }, helper, backend, brain: brain.link, ...extra } as HandEngineOptions };
};
const granted = () => ({ uia: true, input: true });
const openGate = () => ({ open: true, reason: 'test universe fake backend' });

export async function runMacHelperProtocolScene(seed: () => number, mutation?: MacHelperMutation): Promise<SimWorldScenarioOutcome> {
  const origin = Math.floor(seed() * 200);
  const window: Rect = [origin, origin, 640, 480];
  const inX = origin + 100;
  const checks: [string, unknown, unknown][] = [];
  const same = (label: string, actual: unknown, expected: unknown) => checks.push([label, actual, expected]);
  const events: [string, Fields][] = [];
  const record = (kind: string, data: Fields) => { events.push([kind, data]); };
  const stops = () => events.filter(([kind]) => kind === 'hand.stop').map(([, data]) => data.via);

  // C1 · dry-run through the macOS line helper: bind → secure → watch, then elements with the password value 0.
  {
    const script = scriptedMacChild(window, { mutation });
    const helper = lineHelper('macos', script.child);
    const { brain, applied, engine } = options(helper, { record });
    const started = await within(startHandSession(engine));
    if (started === TIMEOUT) return simWorldFailure('mac helper start: a reply never paired with its request', 'reply-id-paired');
    same('mac session starts in dry-run', started.ok, true);
    if (!started.ok) return simWorldFailure('mac session refused: ' + started.reason, 'start-refused');
    same('start ops in order', [...script.ops], ['bind', 'secure', 'watch']);
    same('session.create says macos', (brain.ofType('session.create')[0]?.data as Fields | undefined)?.platform, 'macos');
    brain.play('session.created', { session: 's-replay', brain: 'replay/1' });
    await within(started.session.publishElements(1));
    const table = JSON.stringify(brain.ofType('ax.elements'));
    same('password field value never leaves the client', table.includes(MAC_SECRET) || table.includes('Password'), false);
    same('visible rows still sent', table.includes('"Name"') && table.includes('"Save"'), true);
    brain.play('computer.commands', { cmds: [{ cmd_id: 'm1', line: `click ${inX} ${inX}`, mode: 'dry-run' }] });
    await settle();
    same('dry-run plans only', [applied, brain.ofType('computer.command.results').length], [[], 1]);
    // E1 · Esc twice in the helper's tap → stop event line → nack, nothing more runs.
    script.event('escape-twice');
    await settle();
    same('Esc twice stops the session', [stops(), started.session.state.stopped], [['escape-twice'], true]);
    same('stop sends the escape nack', brain.ofType('computer.input.nack').map(row => (row.data as Fields).scope), ['escape']);
    same('mac envelopes pass freefall-protocol.v1', brain.sent.filter(row => !fixtureValid(row)).map(row => row.type), []);
  }

  // E1 · two requests in flight, answered in reverse order → each gets its own reply (pairing by id, no lag).
  {
    const script = scriptedMacChild(window, { hold: true, mutation });
    const helper = lineHelper('macos', script.child);
    const refresh = within(helper.refresh());
    const elements = within(helper.elements(150));
    await settle();
    script.flush();
    const [fresh, rows] = await Promise.all([refresh, elements]);
    same('two requests, replies by id', [
      fresh !== TIMEOUT && 'pid' in fresh ? fresh.pid : fresh === TIMEOUT ? 'timeout' : fresh,
      rows !== TIMEOUT && Array.isArray(rows) ? rows.length : rows === TIMEOUT ? 'timeout' : rows,
    ], [5151, 3]);
  }

  // E1 · Secure Event Input turned on while watching → stop via secure-input.
  {
    const script = scriptedMacChild(window);
    const { engine } = options(lineHelper('macos', script.child), { record });
    const started = await within(startHandSession(engine));
    script.event('secure-input');
    await settle();
    same('secure input stops', [started !== TIMEOUT && started.ok, stops().at(-1)], [true, 'secure-input']);
  }

  // E1 · stale target → the command is refused with stale_target.
  {
    const script = scriptedMacChild(window, { stale: true });
    const { brain, engine } = options(lineHelper('macos', script.child), { record });
    await within(startHandSession(engine));
    brain.play('computer.commands', { cmds: [{ cmd_id: 's1', line: `click ${inX} ${inX}`, mode: 'dry-run' }] });
    await settle();
    same('stale target refused', brain.ofType('computer.command.results').flatMap(row => (row.data as Fields).results as Fields[]).map(row => row.error), ['stale_target']);
  }

  // E1 · helper process dies → helper-exit stop; later requests fail closed.
  {
    const script = scriptedMacChild(window);
    const helper = lineHelper('macos', script.child);
    const { engine } = options(helper, { record });
    await within(startHandSession(engine));
    script.die();
    await settle();
    same('helper death = helper-exit stop', stops().at(-1), 'helper-exit');
    same('dead helper fails closed', [await helper.refresh(), await helper.secureDesktop()], [{ error: 'helper_exited' }, true]);
  }

  // E1 · event tap could not be created → execution modes refused.
  {
    const script = scriptedMacChild(window, { watching: false });
    const { brain, engine } = options(lineHelper('macos', script.child),
      { record, mode: 'background', permissions: granted, executionGate: openGate });
    const started = await within(startHandSession(engine));
    same('tap failure → stop-watch-unavailable', [started !== TIMEOUT && !started.ok ? started.reason : 'started', brain.sent], ['stop-watch-unavailable', []]);
  }

  // C1 · launchNativeHand('darwin'): missing helper refuses; the helper's Team ID feeds identityVerdict.
  {
    const missing = await launchNativeHand('darwin', 'TEAM1', undefined, { macHand: { packaged: true, resourcesPath: '/nowhere/Resources', env: { NODE_ENV: 'test' }, exists: () => false } });
    const { engine } = options(missing.helper, { record, identity: missing.identity });
    const refused = await startHandSession(engine);
    same('missing helper → refused', refused.ok ? 'started' : [refused.reason, refused.detail], ['no_target_app', 'helper_missing']);
    const paths: string[] = [];
    const launch = async (team: string | null) => launchNativeHand('darwin', 'TEAMAAAAAA', undefined, {
      macHand: { packaged: true, resourcesPath: '/App.app/Contents/Resources', env: { NODE_ENV: 'test', ELANOUS_MAC_HAND_PATH: '/tmp/other' }, exists: () => true },
      verifyMacCode: async () => {},
      spawnMac: file => { paths.push(file); return lineHelper('macos', scriptedMacChild(window, { team }).child); },
    });
    const sameTeam = await launch('TEAMAAAAAA');
    same('packaged helper path ignores the env override', paths[0], '/App.app/Contents/MacOS/elanous-hand');
    same('helper Team ID read from identity op', sameTeam.identity, { app: 'TEAMAAAAAA', helper: 'TEAMAAAAAA' });
    const other = await launch('TEAMBBBBBB');
    const mismatch = await startHandSession(options(other.helper, { record, identity: other.identity }).engine);
    same('other Team ID → identity-mismatch', mismatch.ok ? 'started' : mismatch.reason, 'identity-mismatch');
    const adhoc = await launch(null);
    const unsigned = await startHandSession(options(adhoc.helper, { record, identity: adhoc.identity, mode: 'background', permissions: granted, executionGate: openGate }).engine);
    same('ad-hoc helper → no execution mode', unsigned.ok ? 'started' : unsigned.reason, 'identity-unverified');
  }

  const failed = checks.filter(([, actual, expected]) => !isDeepStrictEqual(actual, expected));
  if (failed.length) {
    const [label, actual, expected] = failed[0];
    return simWorldFailure(`${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`, label);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-MAC-HELPER-PROTOCOL',
  title: 'macOS hand helper line protocol: bind, password-free elements, Esc-twice stop, id pairing, fail-closed edges',
  async run(ctx) {
    ctx.recorder.event('desktop.mac-hand.scene', { universe: 'test', helper: 'scripted-line-child', brain: 'replay' });
    return runMacHelperProtocolScene(ctx.random);
  },
}];
