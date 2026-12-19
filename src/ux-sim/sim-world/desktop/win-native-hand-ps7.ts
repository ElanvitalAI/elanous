// WIN-NATIVE-HAND-PS7 — test universe: fake helper child processes speak the real line protocol to the real
// lineHelper (computer-use-engine.ts) — no engine function is called around the pipe. Branches:
//   pwsh 7 (dedicated runtime) · 5.1 fallback with late replies · the pre-fix 5.1 lag (a reply only after the
//   NEXT request line) · child exit with requests in flight · the helper script's static contract.
// Real PowerShell is not on this machine: the script is checked statically and the real-machine run
// (Azure x64 · forced 5.1 ⊕ dedicated pwsh 7 · N requests → N replies) stays pending — recorded, not faked.
// No real input is ever sent: the fake children answer bind/refresh/secure/watch only. No shadow mode.
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import helperScript from '../../../../apps/desktop/src/native-hand-win.ps1' with { type: 'text' };
import {
  lineHelper, startHandSession, type LineChild, type NativeHandHelper,
} from '../../../../apps/desktop/src/computer-use-engine.js';
import { engineOptions, fakeBackend, replayBrain, settle } from './rtcu-native-input-engine.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

type Fields = Record<string, unknown>;
const APP = 'FixtureApp';
// 출처: #47670 the engine's own burst at session start is 3 lines (bind · secure · watch); 24 is 8× that and still instant.
const BURST = 24;
// 출처: WIN-NATIVE-HAND-PS7 scene — a reply deadline that outlasts the whole late burst (24 × ≤3 ms) yet keeps the lag branch under a second.
export const SCENE_TIMEOUT_MS = 400;

/** Static contract of native-hand-win.ps1 (real PowerShell is not available here). [] = holds. */
export function checkHelperScript(script: string): string[] {
  const missing: [string, RegExp][] = [
    ['raw stdin stream', /Console\.OpenStandardInput\(\)/],
    ['raw stdout stream', /Console\.OpenStandardOutput\(\)/],
    ['UTF-8 without BOM', /new UTF8Encoding\(false\)/],
    ['dedicated reader thread', /new Thread\(/],
    ['ordered queue', /BlockingCollection<string>/],
    ['queue wait with the poll period', /\[ElanousHand\.Inbox\]::Next\(\$pollMs\)/],
    ['flush per reply line', /output\.Flush\(\)/],
    ['hello with host and version', /event = 'hello'; host = \$hostName; version = \$PSVersionTable\.PSVersion\.ToString\(\)/],
    ['edition decides pwsh vs powershell', /\$PSVersionTable\.PSEdition -eq 'Core'/],
  ];
  const forbidden: [string, RegExp][] = [
    ['Console.In reader (OEM code page · synchronized)', /Console\.In\b|\[Console\]::In\b/],
    ['Console.Out writer (OEM code page on 5.1)', /\[Console\]::Out\b/],
    ['ReadLineAsync (synchronous on .NET Framework)', /ReadLineAsync/],
    ['dollar-input (the host would read stdin too)', /\$input\b/i],
    ['Start-Sleep in the request loop', /Start-Sleep/],
    ['input injection', /SendInput|keybd_event|mouse_event|SetCursorPos|SendKeys/],
  ];
  // Comments explain the 5.1 traps by name; only code counts (PowerShell # lines and trailing #, C# // lines).
  const code = script.split(/\r?\n/).filter(line => !/^\s*(?:#|\/\/)/.test(line)).map(line => line.replace(/\s#\s.*$/, '')).join('\n');
  return [
    ...missing.filter(([, pattern]) => !pattern.test(code)).map(([label]) => 'missing: ' + label),
    ...forbidden.filter(([, pattern]) => pattern.test(code)).map(([label]) => 'forbidden: ' + label),
  ];
}

interface FakeChildOptions {
  hello?: { host: string; version: string };
  /** Delay before each reply (late-reply branch); replies stay in request order like the real single loop. */
  delay?: () => number;
  /** The pre-fix 5.1 shape: request k is answered only when request k+1 arrives. */
  lagOne?: boolean;
}

/** A helper child process that speaks the line protocol: chunked writes, split lines, one loop in order. */
export function fakeHelperChild(options: FakeChildOptions = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const exitListeners: (() => void)[] = [];
  const seen: string[] = [];
  let pending = '';
  let held: Fields | null = null;
  let chain = Promise.resolve();
  let alive = true;
  const answer = (request: Fields): Fields => {
    const op = String(request.op);
    const body: Fields = op === 'bind' ? { app: request.app, pid: 4242, startedAt: 't', windows: [[0, 0, 640, 480]], frontmost: true }
      : op === 'refresh' ? { app: APP, pid: 4242, startedAt: 't', windows: [[0, 0, 640, 480]], frontmost: true }
        : op === 'secure' ? { secure: false } : op === 'watch' ? { watching: true } : { error: 'bad_command' };
    return { ...body, id: request.id };
  };
  // Replies are written in two fragments, so the engine's line reader must reassemble them.
  const write = (reply: Fields) => {
    if (!alive) return;
    const text = JSON.stringify(reply) + '\n';
    const cut = Math.max(1, Math.floor(text.length / 2));
    stdout.write(text.slice(0, cut));
    stdout.write(text.slice(cut));
  };
  if (options.hello) stdout.write(JSON.stringify({ event: 'hello', ...options.hello, clr: '4.0.30319.42000' }) + '\n');
  stdin.on('data', chunk => {
    pending += String(chunk);
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines.filter(Boolean)) {
      const request = JSON.parse(line) as Fields;
      seen.push(String(request.id));
      const reply = answer(request);
      if (options.lagOne) {
        if (held) write(held);
        held = reply;
        continue;
      }
      chain = chain.then(async () => {
        const wait = options.delay?.() ?? 0;
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        write(reply);
      });
    }
  });
  const child: LineChild = {
    stdin, stdout,
    kill: () => { exit(); },
    on: (_event, listener) => { exitListeners.push(listener); },
  };
  function exit() {
    if (!alive) return;
    alive = false;
    for (const listener of exitListeners.splice(0)) listener();
  }
  return { child, seen, exit };
}

export type MakeHelper = (child: LineChild) => NativeHandHelper;
const realHelper: MakeHelper = child => lineHelper('windows', child, { replyTimeoutMs: SCENE_TIMEOUT_MS });

/** N requests at once through the real pipe: every reply is its own request's (echoed app) and arrives in order. */
async function burst(helper: NativeHandHelper) {
  const order: number[] = [];
  const replies = await Promise.all(Array.from({ length: BURST }, (_, k) =>
    helper.bind(APP + '-' + k).then(reply => { order.push(k); return reply; })));
  const paired = replies.map((reply, k) => 'error' in reply ? 'error:' + reply.error : reply.app === APP + '-' + k ? 'ok' : 'mispaired:' + reply.app);
  return { order, paired };
}

const inOrder = Array.from({ length: BURST }, (_, k) => k);
const allOk = Array.from({ length: BURST }, () => 'ok');

export async function runNativeHandPs7(seed: () => number, makeHelper: MakeHelper = realHelper,
  script: string = helperScript): Promise<SimWorldScenarioOutcome> {
  const checks: [string, unknown, unknown][] = [];
  const same = (label: string, actual: unknown, expected: unknown) => checks.push([label, actual, expected]);
  const events: [string, Fields][] = [];
  const record = (kind: string, data: Fields) => { events.push([kind, data]); };

  async function session(helper: NativeHandHelper) {
    const { backend } = fakeBackend();
    const brain = replayBrain();
    const started = await startHandSession(engineOptions({ helper, backend, brain: brain.link }, { record, targetApp: APP }));
    if (started.ok) await started.session.stop('tray');
    return started.ok ? 'started' : started.reason;
  }

  // C1 · dedicated pwsh 7: N requests → N replies, paired by id, in order; the runtime lands on the start row.
  {
    const fake = fakeHelperChild({ hello: { host: 'pwsh', version: '7.5.4' } });
    const helper = makeHelper(fake.child);
    const result = await burst(helper);
    same('pwsh 7: N replies paired', result.paired, allOk);
    same('pwsh 7: N replies in request order', result.order, inOrder);
    same('pwsh 7: session starts', await session(helper), 'started');
    same('pwsh 7: start row names the runtime', events.filter(([kind]) => kind === 'hand.session.started').map(([, data]) => [data.host, data.host_version]).at(-1),
      ['pwsh', '7.5.4']);
  }

  // C1 · 5.1 fallback with late replies (each reply waits a few ms): still paired and in order, recorded as powershell.
  {
    const fake = fakeHelperChild({ hello: { host: 'powershell', version: '5.1.26100.2161' }, delay: () => Math.floor(seed() * 4) });
    const helper = makeHelper(fake.child);
    const result = await burst(helper);
    same('5.1 late replies: N replies paired', result.paired, allOk);
    same('5.1 late replies: in request order', result.order, inOrder);
    same('5.1: session starts', await session(helper), 'started');
    same('5.1: start row names the fallback', events.filter(([kind]) => kind === 'hand.session.started').map(([, data]) => [data.host, data.host_version]).at(-1),
      ['powershell', '5.1.26100.2161']);
  }

  // E1 · the pre-fix 5.1 lag (reply only after the next request line): an honest timeout, never another request's reply.
  {
    const fake = fakeHelperChild({ hello: { host: 'powershell', version: '5.1.19041.1' }, lagOne: true });
    const helper = makeHelper(fake.child);
    const first = await helper.bind(APP + '-a');
    const second = await helper.bind(APP + '-b');
    same('lagging helper: first request times out', first, { error: 'helper_timeout' });
    same('lagging helper: the stale reply does not answer the next request', 'error' in second ? second : 'mispaired:' + second.app,
      { error: 'helper_timeout' });
    same('lagging helper: start refused honestly with the runtime', [await session(makeHelper(fakeHelperChild({ hello: { host: 'powershell', version: '5.1.19041.1' }, lagOne: true }).child)),
      events.filter(([kind]) => kind === 'hand.start.refused').map(([, data]) => [data.detail, data.host]).at(-1)],
    ['no_target_app', ['helper_timeout', 'powershell']]);
  }

  // E1 · the child exits with requests in flight: every one fails as helper_exited, and so does the next.
  {
    const fake = fakeHelperChild({ hello: { host: 'pwsh', version: '7.5.4' }, delay: () => 50 });
    const helper = makeHelper(fake.child);
    const inflight = Promise.all([helper.bind(APP + '-x'), helper.refresh(), helper.bind(APP + '-y')]);
    await settle();
    fake.exit();
    same('child exit: in-flight requests fail honestly', await inflight,
      [{ error: 'helper_exited' }, { error: 'helper_exited' }, { error: 'helper_exited' }]);
    same('child exit: later requests fail at once', await helper.bind(APP), { error: 'helper_exited' });
  }

  // C1 · the helper script itself (static: real PowerShell is not on this machine).
  same('helper script contract', checkHelperScript(script), []);

  const failed = checks.filter(([, actual, expected]) => !isDeepStrictEqual(actual, expected));
  if (failed.length) {
    const [label, actual, expected] = failed[0];
    return simWorldFailure(`${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`, label);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-HAND-PS7',
  title: 'Windows hand helper: N requests → N replies in order on pwsh 7 and the 5.1 fallback · runtime recorded',
  async run(ctx) {
    ctx.recorder.event('desktop.hand-ps7.scene', { universe: 'test', child: 'fake-line-protocol', burst: BURST });
    const outcome = await runNativeHandPs7(ctx.random);
    // Honest: the Windows run is not part of this scene.
    ctx.recorder.event('desktop.hand-ps7.real-machine', { status: 'pending', target: 'Azure x64', branches: ['forced 5.1', 'dedicated pwsh 7'] });
    return outcome;
  },
}];
