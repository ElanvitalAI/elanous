import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createAttachApp, type AttachAppDeps } from '../../../els/attach-app.js';
import { attachEls } from '../../../els/attach-client.js';
import { requestEls } from '../../../els/client.js';
import type { ElsPty } from '../../../els/core.js';
import { emptyStack, type OverlayStack } from '../../../els/overlay-stack.js';
import { watchOverlays } from '../../../els/overlay-watch-client.js';
import { popupLayoutPolicy } from '../../../els/popup-layout-policy.js';
import { POPUP_WS } from '../../../els/popup-workspace.js';
import { elsSocketPath, startElsServer, type ElsRequest } from '../../../els/server.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { SIM_WORLD_UNIX_SOCKET_DIR_PREFIX, simWorldUnixSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(new URL('../../worlds/packs/els/els-popup-term-focus.yaml', import.meta.url), 'utf8')) as {
  scenarios: { id: string }[];
  fixture: { cols: number; rows: number; poll_ms: number; wait_ms: number; deadline_ms: number; draft: string; shell: string };
};
const f = pack.fixture;
const size = { cols: f.cols, rows: f.rows };
const cycle = '\x02\t';
const detach = '\x02q';

async function withTestEls<T>(cwd: string, spawn: ((title: string) => ElsPty) | undefined,
  run: (rig: { socket: string; root: string; call: (request: ElsRequest) => Promise<string>; ask: AttachAppDeps['request'];
    make: (ws: string, title: string, showPopup?: boolean) => Promise<string>; closePane: (pane: string) => void }) => Promise<T>, initialStack?: OverlayStack, cliPopupAutofocus?: boolean): Promise<T> {
  // macOS Unix sockets have a shorter path limit than the simulation artifact directory.
  // SimKit passes its nested TMPDIR after building the macOS sandbox profile against the parent temp directory.
  const simKitRoot = process.env.ELANOUS_SIMKIT_RUN_ID ? process.env.ELANOUS_SIM_WORLD_STATE_ROOT : undefined;
  const root = simKitRoot
    ? mkdtempSync(join(dirname(dirname(simKitRoot)), `${SIM_WORLD_UNIX_SOCKET_DIR_PREFIX}pf-`))
    : simWorldUnixSocketDir('pf');
  const previousConfig = getElanousConfigDirOverride();
  const previousConfigSource = getElanousConfigDirOverrideSource();
  const previousConfigEnv = process.env.ELANOUS_CONFIG_DIR;
  delete process.env.ELANOUS_CONFIG_DIR;
  setElanousConfigDir(root, 'flag');
  const previousOwner = process.env.ELANOUS_ELS_OWNER_TOKEN;
  const previousPane = process.env.ELANOUS_ELS_PANE_TOKEN;
  const previousLoginCapture = process.env.ELANOUS_SKIP_LOGIN_ENV;
  process.env.ELANOUS_SKIP_LOGIN_ENV = '1';
  delete process.env.ELANOUS_ELS_PANE_TOKEN;
  try {
    if (initialStack) {
      const dir = dirname(elsSocketPath(root));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'overlays.json'), JSON.stringify(initialStack));
    }
    const started = await startElsServer({ stateRoot: root, cliPopupAutofocus, mailWake: false, stall: false, ps: async () => '', ...(spawn ? { spawn: (_cmd, _dir, title) => spawn(title) } : {}) });
    if (!('close' in started)) throw new Error(started.message);
    const socket = elsSocketPath(root);
    const ask = (request: ElsRequest) => requestEls(socket, request);
    const call = async (request: ElsRequest) => {
      const answer = await ask(request);
      if (answer.exitCode !== 0) throw new Error(answer.message);
      return answer.message;
    };
    const make = async (ws: string, title: string, showPopup = false) =>
      (JSON.parse(await call({ op: 'new', ws, title, showPopup, cwd, command: [f.shell] })) as { pane: string }).pane;
    try {
      return await run({ socket, root, call, ask, make, closePane: pane => { started.core.close(pane); } });
    } finally { await started.close(); }
  } finally {
    if (previousConfig) setElanousConfigDir(previousConfig, previousConfigSource);
    else resetElanousConfigDir();
    if (previousConfigEnv !== undefined) process.env.ELANOUS_CONFIG_DIR = previousConfigEnv;
    if (previousOwner === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    else process.env.ELANOUS_ELS_OWNER_TOKEN = previousOwner;
    if (previousPane !== undefined) process.env.ELANOUS_ELS_PANE_TOKEN = previousPane;
    if (previousLoginCapture === undefined) delete process.env.ELANOUS_SKIP_LOGIN_ENV;
    else process.env.ELANOUS_SKIP_LOGIN_ENV = previousLoginCapture;
    rmSync(root, { recursive: true, force: true });
  }
}

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  const until = Date.now() + f.deadline_ms;
  do {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(f.wait_ms);
  } while (Date.now() < until);
  throw new Error('Timed out waiting for ELS proof');
}

function desktop(cwd: string, ask: AttachAppDeps['request'], attach: AttachAppDeps['attach'], overlays: AttachAppDeps['overlays'], write: AttachAppDeps['write'], options?: Pick<AttachAppDeps, 'now' | 'schedulePopupHint' | 'tile'>) {
  return createAttachApp({
    request: ask, attach, overlays, write, size: () => size, cwd, env: { ...process.env },
    actingSeat: () => undefined, setInterval: () => 0, clearInterval() {}, pollMs: f.poll_ms, chatCommand: ['elanous'],
    memory: { load: () => ({}), save() {} }, ...options,
  });
}

export async function probePopupFocus(cwd: string, protect: boolean, tile = false, input = '\r') {
  const writes = new Map<string, string[]>();
  const spawn = (title: string): ElsPty => {
    const bytes: string[] = [];
    writes.set(title, bytes);
    return { id: title, isAlive: () => true, write: input => bytes.push(input), renderScreen: async () => '', onExit() {}, kill() {} };
  };
  return withTestEls(cwd, spawn, async ({ socket, call, ask, make }) => {
    const pane = await make('main', 'base');
    const first = await make(POPUP_WS, 'first', true);
    const frame = { text: '' };
    let pushed: OverlayStack | undefined;
    let time = 0;
    const hints = new Map<() => void, number>();
    const app = desktop(cwd, ask, (id, dims, handlers) => attachEls(socket, id, dims, handlers), {
      watch: onStack => watchOverlays(socket, stack => { pushed = stack; onStack(stack); }),
    }, text => { frame.text = text; }, {
      ...(tile ? { tile: {} } : {}),
      now: () => time,
      schedulePopupHint: (tick, ms) => {
        hints.set(tick, ms);
        return () => { hints.delete(tick); };
      },
    });
    const stack = async () => JSON.parse(await call({ op: 'overlay', action: 'list' })) as OverlayStack;
    const sync = async () => {
      const snapshot = await stack();
      return waitFor(async () => pushed, pushed => pushed?.rev === snapshot.rev);
    };
    const prepare = (pane: string) => call({ op: 'popup-terminal', action: 'send', pane, text: f.draft, enter: false });
    const firstBytes = writes.get('first')!;
    const paneBytes = writes.get('base')!;
    try {
      await app.start(pane);
      const before = await sync();
      if (protect) {
        app.key('x');
        await waitFor(async () => firstBytes.includes('x'), Boolean);
        const second = await make(POPUP_WS, 'second', true);
        await sync();
        const openWaiting = frame.text.includes('엔터 대기');
        await prepare(second);
        await sync();
        const sendWaiting = frame.text.includes('엔터 대기');
        const blinkMs = popupLayoutPolicy().waitingHintBlinkMs;
        const blink = [...hints].find(([, ms]) => ms === blinkMs);
        if (blink) {
          const [tick] = blink;
          hints.delete(tick);
          time += blinkMs;
          tick();
        }
        const blinkWaiting = frame.text.includes('엔터 대기');
        app.key(input);
        await waitFor(async () => [firstBytes, paneBytes, writes.get('second')!].some(bytes => bytes.join('').endsWith('\r')), Boolean);
        return { openWaiting, sendWaiting, blinkWaiting, firstBytes, popupBytes: writes.get('second')!.filter(bytes => bytes !== f.draft), paneBytes };
      }
      app.key(cycle);
      await prepare(first);
      const after = await sync();
      app.key('\r');
      await waitFor(async () => firstBytes.includes('\r') || paneBytes.includes('\r'), Boolean);
      app.key(cycle);
      await make(POPUP_WS, 'second', true);
      const opened = await sync();
      app.key('y');
      const openedBytes = writes.get('second')!;
      await waitFor(async () => openedBytes.includes('y') || paneBytes.includes('y'), Boolean);
      return { firstLayer: before?.focus.at(-1), secondLayer: after?.focus.at(-1), focus: after?.focus.at(-1),
        popupBytes: firstBytes.filter(bytes => bytes === '\r'), paneBytes, openedLayer: opened?.focus.at(-1), openedBytes };
    } finally {
      for (const _layer of pushed?.layers ?? []) app.key(detach);
      app.key(detach);
    }
  });
}

export async function probePopupAutofocusDisabled(cwd: string) {
  const writes: string[] = [];
  const spawn = (title: string): ElsPty => ({
    id: title, isAlive: () => true, write: bytes => writes.push(bytes), renderScreen: async () => '', onExit() {}, kill() {},
  });
  return withTestEls(cwd, spawn, async ({ call, make }) => {
    const stack = async () => JSON.parse(await call({ op: 'overlay', action: 'list' })) as OverlayStack;
    const initial = await stack();
    const pane = await make(POPUP_WS, 'popup', true);
    const opened = await stack();
    await call({ op: 'popup-terminal', action: 'send', pane, text: f.draft, enter: false });
    const prepared = await stack();
    await call({ op: 'popup-terminal', action: 'focus', pane });
    const manual = await stack();
    return { initialFocus: initial.focus.at(-1), openFocus: opened.focus.at(-1),
      popupVisible: opened.layers.some(layer => (layer.props as { pane?: string })?.pane === pane),
      sendFocus: prepared.focus.at(-1), manualFocus: manual.focus.at(-1), writes };
  }, emptyStack('pane:x'), false);
}

const invalidKeyStack: OverlayStack = {
  rev: 1, counter: 1, focus: ['', 'ov1'],
  layers: [{ id: 'ov1', kind: 'term', key: 'invalid key', band: 'popup', seq: 1, focus: 'owns',
    rect: { anchor: 'center', w: '96%', h: '60%' } }],
};

export async function probePopupSendFailure(cwd: string) {
  const writes: string[] = [];
  const spawn = (): ElsPty => ({
    id: 'send-failure', isAlive: () => true, write: bytes => writes.push(bytes), renderScreen: async () => '', onExit() {}, kill() {},
  });
  return withTestEls(cwd, spawn, async ({ ask, call, make }) => {
    const pane = await make(POPUP_WS, 'send-failure');
    await call({ op: 'overlay', action: 'update', id: 'ov1', props: { pane } });
    const sent = await ask({ op: 'popup-terminal', action: 'send', pane, text: f.draft, enter: false });
    await call({ op: 'overlay', action: 'close', id: 'ov1' });
    const retry = await ask({ op: 'popup-terminal', action: 'focus', pane });
    const stack = JSON.parse(await call({ op: 'overlay', action: 'list' })) as OverlayStack;
    const layer = stack.layers.find(layer => (layer.props as { pane?: string })?.pane === pane);
    return { sent, retry, writes, focused: !!layer && stack.focus.at(-1) === layer.id,
      awaitingEnter: (layer?.props as { cliFocus?: { awaitingEnter: boolean } } | undefined)?.cliFocus?.awaitingEnter };
  }, invalidKeyStack);
}

export async function provePopupRead(cwd: string, transcript: (entry: string) => void) {
  return withTestEls(cwd, undefined, async ({ root, socket, call, ask, make, closePane }) => {
    const base = await make('main', 'base');
    let popup: string | undefined;
    let frame = '';
    let pushed: OverlayStack | undefined;
    const app = desktop(cwd, ask, (pane, dims, handlers) => attachEls(socket, pane, dims, handlers), {
      watch: onStack => watchOverlays(socket, stack => { pushed = stack; onStack(stack); }),
    }, text => { frame = text; });
    const cli = async (...args: string[]) => {
      const child = spawnElanousBun(['--config-dir', root, 'side', ...args], {
        stateDir: root, env: { ...sceneChildTestEnv(), NODE_ENV: 'development', SHELL: f.shell }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      });
      child.stdin.end();
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      transcript(`$ els ${args.map(arg => JSON.stringify(arg)).join(' ')}\n${stdout}${stderr}[exit ${code}]`);
      if (code !== 0) throw new Error(`els ${args.slice(0, 2).join(' ')} exited ${code}`);
      return stdout.trim();
    };
    const sync = async () => {
      const snapshot = JSON.parse(await call({ op: 'overlay', action: 'list' })) as OverlayStack;
      await waitFor(async () => pushed?.rev === snapshot.rev, Boolean);
    };
    const read = (pane: string) => call({ op: 'popup-terminal', action: 'read', pane });
    try {
      const opened = await cli('term', 'open', '--cwd', cwd, '--', f.shell, '--noprofile', '--norc');
      popup = opened;
      await app.start(base);
      await sync();
      await waitFor(() => ask({ op: 'popup-terminal', action: 'read', pane: opened }),
        reply => reply.exitCode === 0 && reply.message.trimEnd().endsWith('$'));
      app.key(cycle);
      await cli('term', 'send', '--no-enter', opened, 'read -s -p pw: X; echo got:${#X}');
      await sync();
      if (!frame.includes('ctrl+b x 닫기')) throw new Error('Prepared popup did not show its close shortcut');
      transcript('$ attach-app key injection: Enter');
      app.key('\r');
      await waitFor(() => read(opened), screen => screen.split('\n').some(line => line.trim() === 'pw:'));
      transcript('$ attach-app key injection: abc + Enter');
      app.key('abc\r');
      try { await waitFor(() => read(opened), screen => screen.split('\n').some(line => line.trim() === 'pw:got:3')); }
      catch (error) { transcript(await read(opened)); throw error; }
      return await cli('pane', 'read', opened);
    } finally {
      for (const _layer of pushed?.layers ?? []) app.key(detach);
      app.key(detach);
      if (popup) await call({ op: 'popup-terminal', action: 'close', pane: popup });
      closePane(base);
    }
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: pack.scenarios[0]!.id,
    title: 'Prepared send reclaims desktop focus with the same layer ID',
    async run({ universeRoot, recorder }) {
      const seen = await probePopupFocus(universeRoot, false);
      recorder.event('keys', seen);
      const ok = seen.firstLayer === 'ov1' && seen.secondLayer === 'ov1' && seen.focus === 'ov1'
        && seen.popupBytes.length === 1 && seen.popupBytes[0] === '\r' && seen.paneBytes.length === 0
        && seen.openedLayer === 'ov3' && seen.openedBytes?.join('') === 'y';
      return ok ? { ok } : { ok, diff: JSON.stringify(seen) };
    },
  },
  {
    id: pack.scenarios[1]!.id,
    title: 'An active terminal keeps typing through another popup open and send',
    async run({ universeRoot, recorder }) {
      const seen = await probePopupFocus(universeRoot, true, false, 'abc\r');
      recorder.event('keys', seen);
      const ok = seen.openWaiting === true && seen.sendWaiting === true && seen.blinkWaiting === false && seen.firstBytes?.join('') === 'xabc\r'
        && seen.popupBytes.length === 0 && seen.paneBytes.length === 0;
      const disabled = await probePopupAutofocusDisabled(universeRoot);
      recorder.event('autofocus-disabled', disabled);
      const optedOut = disabled.initialFocus === 'pane:x' && disabled.openFocus === 'pane:x' && disabled.popupVisible
        && disabled.sendFocus === 'pane:x' && disabled.manualFocus === 'ov1'
        && disabled.writes.length === 1 && disabled.writes[0] === 'echo prepared';
      const failure = await probePopupSendFailure(universeRoot);
      recorder.event('SEND-FAILURE', failure);
      const recovered = failure.sent.exitCode === 0 && failure.sent.sent === true && failure.sent.focus === 'failed'
        && failure.sent.reason === 'els overlay: key must be 1-64 of A-Z a-z 0-9 . _ -'
        && failure.retry.exitCode === 0 && failure.writes.length === 1 && failure.writes[0] === 'echo prepared'
        && failure.focused && failure.awaitingEnter === true;
      return ok && optedOut && recovered ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, disabled, failure }) };
    },
  },
  {
    id: pack.scenarios[2]!.id,
    title: 'Authenticated desktop key injection reaches a real hidden Bash read',
    async run({ universeRoot, recorder }) {
      const screen = await provePopupRead(universeRoot, text => recorder.event('transcript', { text }));
      const ok = screen.split('\n').some(line => line.trim() === 'pw:got:3');
      return ok ? { ok } : { ok, diff: screen };
    },
  },
];
