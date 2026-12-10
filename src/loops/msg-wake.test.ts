import { afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMsgCommands } from '../cli/msg-cli.js';
import { debug } from '../debug/log.js';
import { MsgStore } from '../msg/msg-store.js';
import { SEAT_MESSAGE_ROUTES, messageRouteFor } from './msg-address.js';
import { spawn } from 'node:child_process';
import type { HerdrCliRunner } from '../pty-shell/herdr-prompt.js';
import { createFakeHerdr, type FakeHerdrStatus } from '../ux-sim/fake-herdr.js';
import { claimWake, herdrBinary, isLocalWakeHost, MAX_REDELIVER_ATTEMPTS, PENDING_WAKE_TTL_MS, redeliverLine, redeliverPendingWakes, registerSeatPaneAddress, resolveWake, startPendingWakePoller, wakeLine, wakeRecipient, WAKE_DEBOUNCE_MS, type WakeDeps, fallbackWakeLine, IDLE_WATCH_WAKE, wakeNoneNotice, NO_WAKE_NOTICE } from './msg-wake.js';
import { readSeatRegistry } from './seat-registry.js';

// Real Bun subprocesses can exceed Bun's 5 s default under gate-pod load.
setDefaultTimeout(60_000);

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('noninteractive mail resolves the host-installed Herdr binary without a login PATH', () => {
  expect(herdrBinary({}, () => true)).toEndWith('/.local/bin/herdr');
  expect(herdrBinary({}, () => false)).toBe('herdr');
  expect(herdrBinary({ HERDR_BIN_PATH: '/opt/herdr' }, () => false)).toBe('/opt/herdr');
});

test('mshq registry alias is local only on the HQ host', () => {
  expect(isLocalWakeHost('mshq', {}, 'Joosungui-MacStudio.local')).toBe(true);
  expect(isLocalWakeHost('mshq', {}, 'MacStudioB1')).toBe(false);
  expect(isLocalWakeHost('msb1', {}, 'Joosungui-MacStudio.local')).toBe(false);
});

test('remote tmux wake sends once only after exact registry re-opt-in and never to another seat pane', async () => {
  const root = mkdtempSync(join(tmpdir(), 'msg-remote-tmux-'));
  dirs.push(root);
  const registryPath = join(root, 'seat-registry.json');
  const calls: Array<{ host: string; argv: readonly string[] }> = [];
  let ledger = '%21|seat-TC-H-CX-15|/Users/test/elanous-hq/seats/TC-H-CX-15/work|0|codex\n'
    + '%22|seat-OTHER|/Users/test/elanous-hq/seats/OTHER/work|0|codex\n';
  const deps: WakeDeps = {
    seatStateRoot: root, stateRoot: root, live: true, localHostAliases: ['mshq'],
    listHerdrPanes: () => [], listPtys: () => [],
    remoteTmuxRun: async (host, argv) => {
      calls.push({ host, argv });
      return { code: 0, stdout: argv[0] === 'list-panes' ? ledger : '', stderr: '' };
    },
  };
  registerSeatPaneAddress({ address: 'TC-H-CX-15', paneId: 'wJ:p10', host: 'msb1', enableWake: true }, deps);
  registerSeatPaneAddress({ address: 'TC-H-CX-15', paneId: 'seat-TC-H-CX-15', host: 'msb1', kind: 'tmux', replace: true }, deps);
  expect(readSeatRegistry(registryPath)).toMatchObject({ status: 'ready' });
  expect(await wakeRecipient('TC-H-CX-15', 10, { from: 'OP' }, deps)).toMatchObject({ result: 'skipped', optIn: false });
  expect(calls).toHaveLength(0);
  registerSeatPaneAddress({ address: 'TC-H-CX-15', paneId: 'seat-TC-H-CX-15', host: 'msb1', kind: 'tmux', enableWake: true }, deps);
  expect(await wakeRecipient('TC-H-CX-15', 11, { from: 'OP' }, deps)).toMatchObject({ result: 'injected', wake: 'tmux' });
  expect(calls.map(call => call.argv[0])).toEqual(['list-panes', 'send-keys']);
  expect(calls[1]!.argv).toContain('%21');
  expect(calls[1]!.argv).not.toContain('%22');
  calls.length = 0;
  ledger = '%22|seat-OTHER|/Users/test/elanous-hq/seats/OTHER/work|0|codex\n';
  expect((await wakeRecipient('TC-H-CX-15', 12, { from: 'OP' }, { ...deps, stateRoot: mkdtempSync(join(tmpdir(), 'msg-remote-tmux-claim-')) })).result).not.toBe('injected');
  expect(calls.map(call => call.argv[0])).toEqual(['list-panes']);
});

test('remote tmux SSH output is capped in bytes before parsing multibyte pane data', async () => {
  const root = mkdtempSync(join(tmpdir(), 'msg-remote-tmux-bytes-'));
  dirs.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const fakeSsh = join(bin, 'ssh');
  writeFileSync(fakeSsh, "#!/bin/sh\n/usr/bin/python3 -c 'import sys; sys.stdout.write(\"한\" * 25000)'\n");
  chmodSync(fakeSsh, 0o700);
  const deps: WakeDeps = { seatStateRoot: root, stateRoot: root, live: true, localHostAliases: ['mshq'],
    listHerdrPanes: () => [], listPtys: () => [] };
  registerSeatPaneAddress({ address: 'TC-H-CX-15', paneId: 'seat-TC-H-CX-15', host: 'fake', kind: 'tmux', enableWake: true }, deps);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  try {
    expect(await wakeRecipient('TC-H-CX-15', 100, { from: 'OP' }, deps))
      .toMatchObject({ result: 'failed', reason: 'tmux-list-unavailable' });
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});

async function runMessageCli(dbPath: string, hookStateDir: string, args: string[]): Promise<string[]> {
  const output: string[] = [];
  const program = new Command();
  program.exitOverride();
  registerMsgCommands(program, {
    openStore: () => new MsgStore(dbPath),
    openReadStore: () => new MsgStore(dbPath, { readOnly: true }),
    hookStateDir,
    // ⛔ 실 프로세스 stdin 상속 금지: hook 명령은 readStdin() 으로 stdin 을 읽는데,
    // bun test 가 열린 stdin 을 물고 있으면 영구 블록돼 wakeRecipient 의 3000ms 레이스가
    // 'timeout' 으로 지는 환경성 빨강이 생긴다(stdin EOF 러너에서만 초록).
    readStdin: async () => '',
    out: { log: line => { output.push(String(line)); }, error: line => { throw new Error(line); } },
  });
  await program.parseAsync(['node', 'test', 'msg', ...args]);
  return output;
}

// herdr 깨움은 `eln herdr prompt` 의 생산 함수(herdrPrompt)를 탄다 — 장치 = fake-herdr(`agent get` · `pane run`).
// ⛔ 실 herdr 를 부르지 않는다: 모든 fixture 가 herdrRun 을 주입한다(wrap 은 그 위에 지연·부작용만 얹는다).
function fixture(over: Partial<WakeDeps> = {}, opts: { wrap?: (run: HerdrCliRunner) => HerdrCliRunner; agent?: string; paneId?: string; status?: FakeHerdrStatus } = {}) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'msg-wake-'));
  dirs.push(stateRoot);
  const injected: Array<[string, string]> = [];
  const herdr: Array<[string, string]> = [];
  const warned: string[] = [];
  let now = 1_000_000;
  let turn: 'busy' | 'idle' | undefined = 'idle';
  const paneId = opts.paneId ?? 'wJ:p1';
  const configuredPtys = over.listPtys ?? (() => [{ id: 'tui:1', nickname: 'opt', alive: true, ...(turn ? { turnState: turn } : {}) }]);
  const configuredReadPane = Object.hasOwn(over, 'readPane') ? over.readPane ?? ((path: string) => { try { return readFileSync(path, 'utf8').trim() || null; } catch { return null; } }) : ((path: string) => path.endsWith(join('MK', 'herdr.pane')) ? paneId : null);
  const configuredOptIn = Object.hasOwn(over, 'hasOptIn') ? over.hasOptIn ?? (path => { try { return lstatSync(path).isFile(); } catch { return false; } }) : (() => true);
  const fake = createFakeHerdr({
    panes: [{ paneId, agent: opts.agent ?? 'elanous', status: opts.status ?? 'idle' }, { paneId: 'wJ:p9', agent: opts.agent ?? 'elanous', status: 'idle' }],
    onRun: submission => { herdr.push([submission.paneId, submission.text]); },
  });
  const deps: WakeDeps = {
    stateRoot, seatStateRoot: join(stateRoot, 'seats'), live: true, now: () => now,
    listPtys: configuredPtys,
    listHerdrPanes: over.listHerdrPanes ?? (() => [
      { paneId, sessionId: 'session-opt', title: 'workspace | OPT', cwd: '/tmp/seats/OPT', host: 'local', status: 'idle' },
      { paneId: 'wJ:p9', sessionId: 'session-other', title: 'workspace | OTHER', cwd: '/tmp/seats/OTHER', host: 'local', status: 'idle' },
    ]),
    readPane: configuredReadPane,
    // Focused tests opt every seat in; the human-pane guard has its own tests below.
    hasOptIn: configuredOptIn,
    ptyInjector: async () => async (id, line) => { injected.push([id, line]); },
    herdrRun: opts.wrap ? opts.wrap(fake.run) : fake.run,
    warn: line => warned.push(line),
    readRegistry: () => ({ status: 'ready', registry: { version: 1, seats: Object.keys(SEAT_MESSAGE_ROUTES).map(address => {
      const route = SEAT_MESSAGE_ROUTES[address as keyof typeof SEAT_MESSAGE_ROUTES]!;
      const seatDir = join(over.seatStateRoot ?? join(stateRoot, 'seats'), address);
      const pane = configuredReadPane(join(seatDir, 'herdr.pane'));
      const ptys = configuredPtys();
      const named = ptys.filter(row => row.alive && (row.nickname ?? '').toLowerCase() === address.toLowerCase());
      const ref = configuredReadPane(join(seatDir, 'pty.ref'))?.toLowerCase();
      const byRef = ref ? ptys.filter(row => row.alive && (row.id.toLowerCase() === ref || (row.nickname ?? '').toLowerCase() === ref)) : [];
      const target = pane ?? (named.length === 1 ? named[0]!.id : byRef.length === 1 ? byRef[0]!.id : undefined);
      const wake = pane ? 'herdr' as const : !pane && (named.length === 1 || byRef.length === 1) ? 'pty-inject' as const : 'none' as const;
      return { address, host: 'local', ...(target ? { target } : {}), wake, replyBody: route.replyBody ?? 'agent', optIn: configuredOptIn(join(seatDir, 'wake-inject')) };
    }) } }),
    ...over,
  };
  return { deps, injected, herdr, warned, fake,
    advance: (ms: number) => { now += ms; },
    setTurn: (value: typeof turn) => { turn = value; },
    setPane: (value: FakeHerdrStatus) => { fake.setStatus(paneId, value); } };
}

test('resolves loop rows from the table, seats by exact pty name, then herdr pane, else unknown none', () => {
  const f = fixture();
  expect(resolveWake('COORDINATOR', f.deps)).toEqual({ wake: 'cron', source: 'loop-table' });
  expect(resolveWake('GUARDIAN', f.deps)).toEqual({ wake: 'cron', source: 'loop-table' }); // 수호자 v2 reads its mail each wake
  expect(resolveWake('OPT', f.deps)).toEqual({ wake: 'pty-inject', target: 'tui:1', source: 'seat-registry', host: 'local', optIn: true });
  // `op` is a substring of `opt` — never wake the neighbouring seat.
  expect(resolveWake('OP', f.deps)).toMatchObject({ wake: 'none', source: 'seat-registry', reason: 'registry-wake-disabled' });
  expect(resolveWake('MK', f.deps)).toEqual({ wake: 'herdr', target: 'wJ:p1', source: 'seat-registry', host: 'local', optIn: true });
  // seat-inbox.sh's pty.ref wins over herdr when it names a live row exactly; a dead ref falls through.
  const withRef = fixture({ readPane: path => path.endsWith(join('TC', 'pty.ref')) ? 'TUI:1' : path.endsWith(join('UX', 'pty.ref')) ? 'tui:404' : null });
  expect(resolveWake('TC', withRef.deps)).toEqual({ wake: 'pty-inject', target: 'tui:1', source: 'seat-registry', host: 'local', optIn: true });
  expect(resolveWake('UX', withRef.deps)).toMatchObject({ wake: 'none', source: 'seat-registry', reason: 'registry-wake-disabled' });
  // An address outside the table is never resolved on the host, even with a same-named pty.
  const stray = fixture({ listPtys: () => [{ id: 'tui:9', nickname: 'wakeprobe', alive: true, turnState: 'idle' }] });
  expect(resolveWake('WAKEPROBE', stray.deps)).toEqual({ wake: 'none', source: 'unresolved', reason: 'undeclared-address:candidates=2' });
});

test('routes pane/session and seat-pane addresses from a fake herdr pane census and reports ambiguous seats', () => {
  const f = fixture({
    listHerdrPanes: () => [
      { paneId: 'wT:p4', sessionId: 'sess-4', title: 'work | ABSORB-FAKE', cwd: '/hq/seats/ABSORB-FAKE', status: 'idle' },
      { paneId: 'wT:p5', sessionId: 'sess-5', title: 'work | ABSORB-FAKE', cwd: '/hq/seats/ABSORB-FAKE', status: 'idle' },
    ],
  });
  expect(resolveWake('pane:wT:p4', f.deps)).toMatchObject({ wake: 'herdr', target: 'wT:p4', source: 'herdr.pane' });
  expect(resolveWake('session:sess-5', f.deps)).toMatchObject({ wake: 'herdr', target: 'wT:p5', source: 'herdr.pane' });
  expect(resolveWake('TC/p4', { ...f.deps, listHerdrPanes: () => [{ paneId: 'wT:p4', title: 'work | TC', cwd: '/hq/seats/TC', status: 'idle' }] })).toMatchObject({ wake: 'herdr', target: 'wT:p4' });
  expect(resolveWake('ABSORB-FAKE', f.deps)).toMatchObject({ wake: 'none', reason: 'ambiguous-seat:candidates=2' });
  const duplicateRegisteredSeat = resolveWake('ABSORB-3', { ...f.deps, readRegistry: () => ({ status: 'absent' as const }), listHerdrPanes: () => [
    { paneId: 'wT:p6', title: 'work | ABSORB-3', cwd: '/hq/seats/ABSORB-3', status: 'idle' },
    { paneId: 'wT:p7', title: 'work | ABSORB-3', cwd: '/hq/seats/ABSORB-3', status: 'idle' },
  ] });
  expect(duplicateRegisteredSeat).toMatchObject({ wake: 'none', reason: 'ambiguous-seat:candidates=2' });
});

test('#23 registry pane present with agent_status=done is a live wake target; only an absent pane is dead', () => {
  const readRegistry: WakeDeps['readRegistry'] = () => ({ status: 'ready', registry: { version: 1, seats: [
    { address: 'RES-INFRA', host: 'local', target: 'wK:p3', wake: 'herdr', replyBody: 'agent', optIn: true },
  ] } });
  const deps = fixture({ readRegistry }).deps;
  expect(resolveWake('RES-INFRA', { ...deps, listHerdrPanes: () => [{ paneId: 'wK:p3', status: 'done' }] }))
    .toMatchObject({ wake: 'herdr', target: 'wK:p3', source: 'seat-registry' });
  expect(resolveWake('pane:wK:p3', { ...deps, listHerdrPanes: () => [{ paneId: 'wK:p3', status: 'done' }] }))
    .toMatchObject({ wake: 'herdr', target: 'wK:p3', source: 'herdr.pane' });
  expect(resolveWake('RES-INFRA', { ...deps, listHerdrPanes: () => [{ paneId: 'wK:p9', status: 'idle' }] }))
    .toMatchObject({ wake: 'none', source: 'unresolved', reason: 'dead-pane-address:candidates=0' });
});

test('registry herdr targets require one live matching census pane', () => {
  const readRegistry: WakeDeps['readRegistry'] = () => ({ status: 'ready', registry: { version: 1, seats: [
    { address: 'OPC', host: 'local', target: 'wT:p4', wake: 'herdr', replyBody: 'agent', optIn: true },
  ] } });
  const deps = fixture({ readRegistry }).deps;
  expect(resolveWake('OPC', { ...deps, listHerdrPanes: () => [{ paneId: 'wT:p4', status: 'idle' }] }))
    .toMatchObject({ wake: 'herdr', target: 'wT:p4', source: 'seat-registry' });
  expect(resolveWake('OPC', { ...deps, listHerdrPanes: () => [{ paneId: 'wT:p4', status: 'dead' }] }))
    .toMatchObject({ wake: 'none', source: 'unresolved', reason: 'dead-pane-address:candidates=1' });
  expect(resolveWake('OPC', { ...deps, listHerdrPanes: () => [
    { paneId: 'wT:p4', status: 'idle' }, { paneId: 'wT:p4', status: 'idle' },
  ] })).toMatchObject({ wake: 'none', reason: 'ambiguous-pane:candidates=2' });
});

test('remote-host registry seats skip the local pane census; the remote prompt stays the liveness gate', () => {
  // RES-MAIL-DOWNLINK-ROOTFIX-0820: 원격 host 자리는 로컬 herdr census 에 없다 —
  // 로컬 census 가 dead-pane-address 를 내리면 하향선이 조용히 끊긴다(4.5일 무경보 재발).
  // 등록부 host 가 로컬이 아니면 동기 검증은 통과시키고, 진짜 liveness/idle 관문은
  // herdrPrompt(requirePaneListStatus) 의 원격 census 에 맡긴다.
  const readRegistry: WakeDeps['readRegistry'] = () => ({ status: 'ready', registry: { version: 1, seats: [
    { address: 'RES23N04', host: 'msb1', target: 'w5:p2N', wake: 'herdr', replyBody: 'agent', optIn: true },
  ] } });
  const deps = fixture({ readRegistry, listHerdrPanes: () => [] }).deps;
  expect(resolveWake('RES23N04', deps)).toMatchObject({ wake: 'herdr', target: 'w5:p2N', source: 'seat-registry' });
  // 원격 pane 이 로컬 census 에 우연히 같은 paneId 로 있어도 로컬 상태(dead/unknown)로 판정하지 않는다.
  expect(resolveWake('RES23N04', { ...deps, listHerdrPanes: () => [{ paneId: 'w5:p2N', status: 'dead' }] }))
    .toMatchObject({ wake: 'herdr', target: 'w5:p2N', source: 'seat-registry' });
});

test('remote wake uses the remote census and never submits to a missing or working pane', async () => {
  for (const state of ['missing', 'working', 'idle'] as const) {
    const remote = createFakeHerdr({ panes: state === 'missing' ? [] : [
      { paneId: 'w5:p2N', agent: 'elanous', status: state },
    ] });
    const hosts: string[] = [];
    const f = fixture({
      localHostAliases: ['mshq'],
      listHerdrPanes: () => [],
      readRegistry: () => ({ status: 'ready', registry: { version: 1, seats: [
        { address: 'RES23N04', host: 'msb1', target: 'w5:p2N', wake: 'herdr', replyBody: 'agent', optIn: true },
      ] } }),
      herdrRunForHost: host => { hosts.push(host); return remote.run; },
      herdrRun: async () => { throw new Error('local herdr must not be used'); },
    });
    const result = await wakeRecipient('RES23N04', 1, { from: 'OP' }, f.deps);
    expect(hosts).toEqual(['msb1']);
    expect(remote.calls().some(argv => argv[0] === 'pane' && argv[1] === 'list')).toBe(true);
    if (state === 'idle') {
      expect(result.result).toBe('injected');
      expect(remote.submissions()).toHaveLength(1);
      expect(remote.submissions()[0]!.paneId).toBe('w5:p2N');
    } else {
      expect(result.result).not.toBe('injected');
      expect(remote.submissions()).toHaveLength(0);
      expect(remote.calls().some(argv => argv[0] === 'pane' && argv[1] === 'run')).toBe(false);
    }
  }
});

test('remote census dead and working states guarantee zero injection across herdr, els, and tmux', async () => {
  // #37980 / MSG-WAKE-REMOTE-CENSUS-TEST: 원격 자리 census 가 dead / working / missing 이면
  // herdr · els · tmux 어느 경로에서도 입력 주입 0 이고, 같은 fixture 에서 창 반환 뒤 idle 전환 시 재시도된다.
  let remoteStatus: 'dead' | 'working' | 'idle' = 'dead';
  const herdrCalls: string[][] = [];
  const remoteHerdr = createFakeHerdr({ panes: [{ paneId: 'w5:p2N', agent: 'elanous', status: 'idle' }] });
  const herdrFix = fixture({
    localHostAliases: ['mshq'],
    listHerdrPanes: () => [],
    readRegistry: () => ({ status: 'ready', registry: { version: 1, seats: [
      { address: 'RES23N04', host: 'msb1', target: 'w5:p2N', wake: 'herdr', replyBody: 'agent', optIn: true },
    ] } }),
    herdrRunForHost: () => async (argv, ms) => {
      herdrCalls.push([...argv]);
      if (remoteStatus !== 'idle' && argv[0] === 'pane' && argv[1] === 'list') {
        return { code: 0, stdout: JSON.stringify({ result: { panes: [{ pane_id: 'w5:p2N', agent: 'elanous', agent_status: remoteStatus }] } }), stderr: '' };
      }
      return remoteHerdr.run(argv, ms);
    },
    herdrRun: async () => { throw new Error('local herdr must not be used'); },
  });
  for (const state of ['dead', 'working'] as const) {
    remoteStatus = state;
    expect((await wakeRecipient('RES23N04', state === 'dead' ? 1 : 2, { from: 'OP' }, herdrFix.deps)).result).toBe('busy');
    expect(herdrCalls.some(argv => argv[0] === 'pane' && argv[1] === 'run')).toBe(false);
  }
  // busy/dead 실패가 claim 창을 돌려줬으므로 동일 fixture 에서 idle 전환 즉시 주입된다.
  remoteStatus = 'idle';
  expect((await wakeRecipient('RES23N04', 3, { from: 'OP' }, herdrFix.deps)).result).toBe('injected');
  expect(herdrCalls.some(argv => argv[0] === 'pane' && argv[1] === 'run')).toBe(true);

  for (const state of ['exited', 'working', 'missing'] as const) {
    const elsOps: string[] = [];
    const f = fixture({
      localHostAliases: ['mshq'],
      elsRequestForHost: async (_host, req) => {
        elsOps.push(req.op);
        if (req.op === 'ls') {
          return {
            exitCode: 0,
            message: JSON.stringify({ panes: state === 'missing' ? [] : [{ address: 'w1/t1/p1', pane: 'p1', ptyId: 'pty_1', seat: 'RES-ELS' }] }),
          };
        }
        if (req.op === 'status') {
          return {
            exitCode: 0,
            message: state === 'exited'
              ? JSON.stringify({ state: 'exited', inputEmpty: false, reason: 'dead' })
              : JSON.stringify({ state: 'working', inputEmpty: false, reason: 'running' }),
          };
        }
        throw new Error(`unexpected els op ${req.op}`);
      },
      readRegistry: () => ({ status: 'ready', registry: { version: 1, seats: [
        { address: 'RES-ELS', host: 'msb1', target: 'els:w1/t1/p1', wake: 'els', replyBody: 'agent', optIn: true },
      ] } }),
    });
    const out = await wakeRecipient('RES-ELS', 2, { from: 'OP' }, f.deps);
    expect(out.result).toBe('busy');
    expect(elsOps).not.toContain('send-verified');
  }

  let tmuxDead: '1' | '0' = '1';
  const tmuxCalls: string[][] = [];
  const tmuxFix = fixture({
    localHostAliases: ['mshq'],
    remoteTmuxRun: async (_host, argv) => {
      tmuxCalls.push([...argv]);
      if (argv[0] === 'list-panes') {
        return { code: 0, stdout: `%7|seat-RES-TMUX|/hq/elanous-hq/seats/RES-TMUX|${tmuxDead}|codex\n`, stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
    readRegistry: () => ({ status: 'ready', registry: { version: 1, seats: [
      { address: 'RES-TMUX', host: 'msb1', target: '%7', wake: 'tmux', replyBody: 'agent', optIn: true },
    ] } }),
  });
  expect(await wakeRecipient('RES-TMUX', 3, { from: 'OP' }, tmuxFix.deps)).toMatchObject({ result: 'busy', reason: 'tmux-seat-pane-absent-or-ambiguous' });
  expect(tmuxCalls.some(argv => argv[0] === 'send-keys')).toBe(false);
  tmuxDead = '0';
  expect((await wakeRecipient('RES-TMUX', 4, { from: 'OP' }, tmuxFix.deps)).result).toBe('injected');
  expect(tmuxCalls.some(argv => argv[0] === 'send-keys')).toBe(true);
});

test('pane title and cwd disagreement stays ambiguous instead of routing either seat', () => {
  const f = fixture({ readRegistry: () => ({ status: 'absent' }), listHerdrPanes: () => [
    { paneId: 'wT:p4', sessionId: 'sess-4', title: 'work | OTHER', cwd: '/hq/seats/TC', status: 'idle' },
  ] });
  expect(resolveWake('TC', f.deps)).toMatchObject({ wake: 'none', reason: 'ambiguous-seat:candidates=1' });
  expect(resolveWake('OTHER/p4', f.deps)).toMatchObject({ wake: 'none', reason: 'ambiguous-pane:candidates=1' });
});

test('missing pane address fields preserve unknown instead of confirming dead addresses', () => {
  const sessionMissing = fixture({ listHerdrPanes: () => [
    { paneId: 'wT:p4', title: 'work | TC', cwd: '/hq/seats/TC', status: 'idle' },
  ] });
  expect(resolveWake('session:sess-4', sessionMissing.deps))
    .toMatchObject({ wake: 'none', source: 'unresolved', reason: 'session-address-fields-unknown:candidates=1' });
  const seatMissing = fixture({ readRegistry: () => ({ status: 'absent' }), listHerdrPanes: () => [
    { paneId: 'wT:p4', title: 'work | OPC', status: 'idle' },
  ] });
  expect(resolveWake('OPC', seatMissing.deps))
    .toMatchObject({ wake: 'none', source: 'unresolved', reason: 'seat-address-fields-unknown:candidates=1' });
  // GATE-DESK-MAIL-WAKE: an address a loop agent declares (TC → tc-super-agent) is read by that agent's next tick, not «모름»
  expect(resolveWake('TC', seatMissing.deps)).toEqual({ wake: 'cron', target: 'tc-super-agent', source: 'loop-agent' });
});

test('pane census command failures and malformed rows stay unknown; direct panes require one live match', () => {
  const failed = fixture({ listHerdrPanes: undefined, runHerdrPaneList: () => ({ status: null, stdout: '', error: new Error('timeout') }) });
  expect(resolveWake('pane:wT:p4', failed.deps)).toMatchObject({ wake: 'none', source: 'unresolved', reason: 'pane-census-unavailable:candidates=unknown' });
  const malformed = fixture({ listHerdrPanes: undefined, runHerdrPaneList: () => ({ status: 0, stdout: '{"result":{"panes":[{"pane_id":4}]}}' }) });
  expect(resolveWake('session:sess-4', malformed.deps)).toMatchObject({ wake: 'none', reason: 'pane-census-unavailable:candidates=unknown' });
  const malformedField = fixture({ listHerdrPanes: undefined, runHerdrPaneList: () => ({ status: 0, stdout: '{"result":{"panes":[{"pane_id":"wT:p4","session_id":4,"agent_status":"idle"}]}}' }) });
  expect(resolveWake('pane:wT:p4', malformedField.deps)).toMatchObject({ wake: 'none', reason: 'pane-census-unavailable:candidates=unknown' });
  const duplicated = fixture({ listHerdrPanes: () => [
    { paneId: 'wT:p4', status: 'idle' }, { paneId: 'wT:p4', status: 'idle' },
  ] });
  expect(resolveWake('pane:wT:p4', duplicated.deps)).toMatchObject({ wake: 'none', reason: 'ambiguous-pane:candidates=2' });
  const dead = fixture({ listHerdrPanes: () => [{ paneId: 'wT:p4', status: 'dead' }] });
  expect(resolveWake('pane:wT:p4', dead.deps)).toMatchObject({ wake: 'none', reason: 'dead-pane-address:candidates=1' });
  const statusUnknown = fixture({ listHerdrPanes: () => [{ paneId: 'wT:p4' }] });
  expect(resolveWake('pane:wT:p4', statusUnknown.deps)).toMatchObject({ wake: 'none', reason: 'pane-status-unknown:candidates=1' });
  const agentStatusWins = fixture({ listHerdrPanes: undefined, runHerdrPaneList: () => ({ status: 0, stdout: '{"result":{"panes":[{"pane_id":"wT:p4","status":"running","agent_status":"idle"}]}}' }) });
  expect(resolveWake('pane:wT:p4', agentStatusWins.deps)).toMatchObject({ wake: 'herdr', target: 'wT:p4' });
  const titleAndCwd = fixture({ listHerdrPanes: () => [{ paneId: 'wT:p4', title: 'work | OTHER', cwd: '/hq/seats/TC', status: 'idle' }] });
  expect(resolveWake('TC/p4', titleAndCwd.deps)).toMatchObject({ wake: 'none', reason: 'ambiguous-pane:candidates=1' });
  expect(resolveWake('pane:wT:p99', titleAndCwd.deps)).toMatchObject({ wake: 'none', reason: 'dead-pane-address:candidates=0' });
  expect(resolveWake('session:missing', titleAndCwd.deps)).toMatchObject({ wake: 'none', reason: 'session-address-fields-unknown:candidates=1' });
  const mixedSeat = fixture({ listHerdrPanes: () => [
    { paneId: 'wT:p4', title: 'work | ABSORB-FAKE', cwd: '/hq/seats/ABSORB-FAKE', status: 'idle' },
    { paneId: 'wT:p5', title: 'work | ABSORB-FAKE', cwd: '/hq/seats/ABSORB-FAKE', status: 'dead' },
  ] });
  expect(resolveWake('ABSORB-FAKE', mixedSeat.deps)).toMatchObject({ wake: 'none', reason: 'ambiguous-seat:candidates=2' });
});

test('Herdr 0.9.1 pane census retries without unsupported --json', () => {
  const calls: string[][] = [];
  const f = fixture({ listHerdrPanes: undefined, runHerdrPaneList: args => {
    calls.push([...args]);
    return args.includes('--json')
      ? { status: 2, stdout: '', stderr: 'error: unknown option: --json' }
      : { status: 0, stdout: '{"result":{"panes":[{"pane_id":"wT:p4","agent_status":"idle"}]}}' };
  } });
  expect(resolveWake('pane:wT:p4', f.deps)).toMatchObject({ wake: 'herdr', target: 'wT:p4' });
  expect(calls).toEqual([['pane', 'list', '--json'], ['pane', 'list']]);
});

test('explicit herdr registration is not shadowed by a same-named PTY', () => {
  const f = fixture({
    readPane: path => path.endsWith(join('OPT', 'herdr.pane')) ? 'wJ:p42' : null,
    listPtys: () => [{ id: 'tui:1', nickname: 'opt', alive: true, turnState: 'idle' }],
    listHerdrPanes: () => [{ paneId: 'wJ:p42', sessionId: 'session-opt', title: 'workspace | OPT', cwd: '/tmp/seats/OPT', host: 'local', status: 'idle' }],
  });
  expect(resolveWake('OPT', f.deps)).toEqual({ wake: 'herdr', target: 'wJ:p42', source: 'seat-registry', host: 'local', optIn: true });
});

test('unknown migration host cannot be used as an active registration', () => {
  const f = fixture({ readRegistry: undefined });
  expect(() => registerSeatPaneAddress({ address: 'MK', paneId: 'wJ:p2', host: 'unknown', enableWake: true }, f.deps)).toThrow('invalid host');
});

test('replacing a registered pane revokes old wake consent unless fresh --wake is explicit', () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-replace-'));
  dirs.push(seats);
  let currentPane = 'wJ:p1';
  const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined, listPtys: () => [], readRegistry: undefined,
    listHerdrPanes: () => [{ paneId: currentPane, title: 'workspace | MK', cwd: '/tmp/seats/MK', status: 'idle' }] });
  expect(registerSeatPaneAddress({ address: 'MK', paneId: 'wJ:p1', host: 'local', enableWake: true }, f.deps).wakeEnabled).toBe(true);
  const replaced = registerSeatPaneAddress({ address: 'MK', paneId: 'wJ:p2', host: 'local', replace: true }, f.deps);
  expect(replaced.wakeEnabled).toBe(false);
  currentPane = 'wJ:p2';
  expect(resolveWake('MK', f.deps)).toMatchObject({ wake: 'herdr', target: 'wJ:p2', optIn: false });
  const reconsented = registerSeatPaneAddress({ address: 'MK', paneId: 'wJ:p3', host: 'local', replace: true, enableWake: true }, f.deps);
  expect(reconsented.wakeEnabled).toBe(true);
  currentPane = 'wJ:p3';
  expect(resolveWake('MK', f.deps)).toMatchObject({ wake: 'herdr', target: 'wJ:p3', optIn: true });
});

test('a symlinked legacy pane index fails registration before the registry is written (#22 사후리뷰 · JUD-B must 1)', () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-panesymlink-'));
  dirs.push(seats);
  const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined, listPtys: () => [], readRegistry: undefined,
    listHerdrPanes: () => [] });
  const first = registerSeatPaneAddress({ address: 'MK', paneId: 'wJ:p1', host: 'local', enableWake: true }, f.deps);
  const beforeRegistry = readFileSync(first.registryFile, 'utf8');
  const paneIndex = join(seats, 'OP', 'tools', 'seat-panes.tsv');
  const paneIndexTarget = join(seats, 'panes-target.tsv');
  writeFileSync(paneIndexTarget, 'MK\twJ:p1\n');
  rmSync(paneIndex);
  symlinkSync(paneIndexTarget, paneIndex);
  expect(() => registerSeatPaneAddress({ address: 'MK', paneId: 'wJ:p9', host: 'local', replace: true }, f.deps)).toThrow('seat pane directory must not be a symlink');
  // 부분 커밋 금지: 실패 시 registry 는 이전 상태 그대로.
  expect(readFileSync(first.registryFile, 'utf8')).toBe(beforeRegistry);
});

test('all registered addresses reach a pane consumer for ten messages per Codex, Claude, and remote route', async () => {
  const registered = Object.keys(SEAT_MESSAGE_ROUTES);
  expect(registered).toContain('NT-1');
  expect(registered).toContain('NT-3');
  expect(registered).toContain('LEDGER');
  expect(registered).toContain('R-GCP1C');
  expect(registered).toContain('MVP-B');
  for (const address of registered) expect(messageRouteFor(address)?.wakeFrom).toBe('host');

  const runtimes = [
    { name: 'Codex' as const, agent: 'codex', status: 'idle' as const },
    { name: 'Claude' as const, agent: 'claude', status: 'idle' as const },
    // The pane is remote by workspace, while Herdr still identifies its runtime as supported.
    { name: 'remote' as const, agent: 'claude', status: 'idle' as const },
  ];
  for (const address of registered) for (const runtime of runtimes) {
    const paneId = 'wJ:' + address.toLowerCase() + '-' + runtime.name.toLowerCase();
    const f = fixture({
      listPtys: () => [],
      readPane: path => path.endsWith(join(address, 'herdr.pane')) ? paneId : null,
    }, { agent: runtime.agent, paneId, status: runtime.status });
    const dbPath = join(f.deps.stateRoot!, 'messages.db');
    const hookStateDir = join(f.deps.stateRoot!, 'hook-state');
    const store = new MsgStore(dbPath);
    const completed: number[] = [];
    // This simulated pane consumer invokes the production message hook after successful submission.
    // A rejected pane run does neither the hook read nor acknowledgement.
    f.deps.herdrRun = async (argv, timeoutMs) => {
      const result = await f.fake.run(argv, timeoutMs);
      if (result.code === 0 && argv[0] === 'pane' && argv[1] === 'run') {
        const sender = address === 'OP' ? 'MK' : 'OP';
        const hookOutput = await runMessageCli(dbPath, hookStateDir, [
          'hook', '--event', 'user-prompt-submit', '--format', runtime.name === 'Codex' ? 'codex' : 'claude', '--seat', address,
        ]);
        const hookContext = JSON.parse(hookOutput[0]!) as { hookSpecificOutput?: { additionalContext?: string } };
        const deliveredIds = [...(hookContext.hookSpecificOutput?.additionalContext ?? '').matchAll(new RegExp(`#(\\d+) ${sender}→`, 'g'))].map(match => match[1]!);
        for (const id of deliveredIds) await runMessageCli(dbPath, hookStateDir, ['ack', '--id', id, '--to', address]);
      }
      return result;
    };
    try {
      for (let index = 0; index < 10; index++) {
        const sender = address === 'OP' ? 'MK' : 'OP';
        const message = store.post({ from: sender, to: address, body: runtime.name + ' task ' + (index + 1) });
        const wake = await wakeRecipient(address, message.id, { from: sender }, f.deps);
        expect(wake.result).toBe('injected');
        expect(store.unreadCount(address)).toBe(0);
        completed.push(message.id);
        f.advance(WAKE_DEBOUNCE_MS);
      }
      expect(completed).toHaveLength(10);
      expect(store.unreadCount(address)).toBe(0);
      expect(f.herdr).toHaveLength(10);
      expect(f.herdr.every(([pane]) => pane === paneId)).toBe(true);
    } finally { store.close(); }
  }
});

test('a rejected production pane submission does not run the message hook or acknowledge unread mail', async () => {
  const f = fixture();
  const store = new MsgStore(join(f.deps.stateRoot!, 'messages.db'));
  try {
    const message = store.post({ from: 'OP', to: 'MK', body: 'leave unread when the pane rejects submission' });
    f.deps.herdrRun = async (argv, timeoutMs) => {
      if (argv[0] === 'pane' && argv[1] === 'run') return { code: 1, stdout: '', stderr: 'submission rejected' };
      return f.fake.run(argv, timeoutMs);
    };
    expect((await wakeRecipient('MK', message.id, { from: 'OP' }, f.deps)).result).toBe('failed');
    expect(store.unreadCount('MK')).toBe(1);
    expect(f.herdr).toEqual([]);
  } finally { store.close(); }
});

test('post wakes an idle pty once, logs msg.wake, and debounces the address for five minutes', async () => {
  const f = fixture();
  const log = spyOn(debug, 'log');
  try {
    const first = await wakeRecipient('OPT', 7, { from: 'OP' }, f.deps);
    expect(first.result).toBe('injected');
    expect(f.injected).toEqual([['tui:1', wakeLine('OP', 'OPT', 7)]]);
    expect(f.injected[0]![1]).toBe('[우편 깨움] OP → OPT #7 — eln msg list --to OPT 로 읽고 처리');
    expect(log.mock.calls.filter(call => call[0] === 'msg.wake')).toEqual([
      ['msg.wake', 'pty-inject', { address: 'OPT', msgId: 7, wake: 'pty-inject', result: 'injected', reason: 'seat-registry', host: 'local', target: 'tui:1' }],
    ]);
    expect((await wakeRecipient('OPT', 8, { from: 'OP' }, f.deps)).result).toBe('debounced');
    f.advance(WAKE_DEBOUNCE_MS);
    expect((await wakeRecipient('OPT', 9, { from: 'OP' }, f.deps)).result).toBe('injected');
    expect(f.injected).toHaveLength(2);
  } finally { log.mockRestore(); }
});

test('busy or unrecorded turn and non-idle herdr panes inject nothing', async () => {
  const f = fixture();
  f.setTurn('busy');
  expect(await wakeRecipient('OPT', 1, { from: 'OP' }, f.deps)).toMatchObject({ result: 'busy', reason: 'turn=busy' });
  f.setTurn(undefined);
  expect(await wakeRecipient('OPT', 2, { from: 'OP' }, f.deps)).toMatchObject({ result: 'busy', reason: 'turn=unknown' });
  f.setPane('working');
  expect(await wakeRecipient('MK', 3, { from: 'OP' }, f.deps)).toMatchObject({ wake: 'herdr', result: 'busy', reason: 'agent_status=working' });
  expect(f.injected).toEqual([]);
  expect(f.herdr).toEqual([]);
  f.setPane('idle');
  expect((await wakeRecipient('MK', 4, { from: 'OP' }, f.deps)).result).toBe('injected');
  expect(f.herdr).toEqual([['wJ:p1', wakeLine('OP', 'MK', 4)]]);
});

test('herdr wake uses pane-list idle status before pane run, blocked waits, built-in agents too', async () => {
  const f = fixture();
  expect((await wakeRecipient('MK', 1, { from: 'OP' }, f.deps)).result).toBe('injected');
  // Herdr structure is checked immediately before the bracketed `pane run`.
  expect(f.fake.calls()).toEqual([
    ['pane', 'list', '--workspace', 'wJ'], ['pane', 'list', '--workspace', 'wJ'],
    ['pane', 'run', 'wJ:p1', wakeLine('OP', 'MK', 1)],
  ]);
  f.advance(WAKE_DEBOUNCE_MS);
  f.setPane('blocked');
  expect(await wakeRecipient('MK', 2, { from: 'OP' }, f.deps)).toMatchObject({ wake: 'herdr', result: 'busy', reason: 'agent_status=blocked' });
  f.setPane('done');
  // #23: herdr `done` = Idle ∧ seen=false — an empty input, injected like idle.
  expect((await wakeRecipient('MK', 3, { from: 'OP' }, f.deps)).result).toBe('injected');
  expect(f.herdr.map(([, line]) => line)).toEqual([wakeLine('OP', 'MK', 1), wakeLine('OP', 'MK', 3)]);
  // 자리 폴더가 대상을 정했으니 라벨은 묻지 않는다 — claude/codex pane 도 예전처럼 깨운다(not_elanous 로 막지 않음).
  const claude = fixture({}, { agent: 'claude' });
  expect((await wakeRecipient('MK', 4, { from: 'OP' }, claude.deps)).result).toBe('injected');
  expect(claude.herdr).toEqual([['wJ:p1', wakeLine('OP', 'MK', 4)]]);
});

test('herdr wake logs loops.msg-wake herdr-prompt; a herdr error is failed and gives the window back', async () => {
  const log = spyOn(debug, 'log');
  try {
    const f = fixture();
    expect((await wakeRecipient('MK', 1, { from: 'OP' }, f.deps)).result).toBe('injected');
    const lines = log.mock.calls.filter(call => call[0] === 'loops.msg-wake' && call[1] === 'herdr-prompt').map(call => call[2] as Record<string, unknown>);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ seat: 'MK', msgId: 1, target: 'wJ:p1', result: 'injected', accepted: true, reason: 'submitted', status: 'idle', agent: 'elanous' });
    expect(typeof lines[0]!.ms).toBe('number');
    const gone = fixture({ readPane: path => path.endsWith(join('MK', 'herdr.pane')) ? 'wZ:p404' : null });
    expect(await wakeRecipient('MK', 2, { from: 'OP' }, gone.deps)).toMatchObject({ result: 'no-wake', reason: 'dead-pane-address:candidates=0' });
    expect(gone.herdr).toEqual([]);
    // 아무것도 안 들어갔으니 창을 돌려준다 — pane 을 고치면 다음 글이 바로 깨운다.
    const fixed = fixture({ stateRoot: gone.deps.stateRoot });
    expect((await wakeRecipient('MK', 3, { from: 'OP' }, fixed.deps)).result).toBe('injected');
  } finally { log.mockRestore(); }
});

test('replies and self-addressed notes never wake; cron defers; the test universe never calls pty or herdr', async () => {
  const f = fixture();
  expect((await wakeRecipient('OPT', 1, { from: 'OP', kind: 'reply' }, f.deps)).result).toBe('skipped-reply');
  expect((await wakeRecipient('OPT', 2, { from: 'opt' }, f.deps)).result).toBe('skipped-self');
  expect((await wakeRecipient('COORDINATOR', 3, { from: 'OP' }, f.deps)).result).toBe('wake-deferred');
  const isolated = fixture({ live: false });
  expect((await wakeRecipient('OPT', 4, { from: 'OP' }, isolated.deps)).result).toBe('skipped-test-universe');
  expect([...f.injected, ...isolated.injected]).toEqual([]);
});

test('an eln seat with autowake says wake=eln-idle-watch; without the file it stays wake=none', async () => {
  const watched = fixture({ hasOptIn: (path) => path.endsWith('/UX/autowake') });
  expect(await wakeRecipient('UX', 1, { from: 'OP' }, watched.deps)).toMatchObject({ result: 'no-wake' });
  expect(watched.warned.at(-1)).toContain('wake=eln-idle-watch');
  expect(watched.warned.at(-1)).not.toContain('wake=none');
  const plain = fixture({ hasOptIn: () => false });
  expect(await wakeRecipient('UX', 2, { from: 'OP' }, plain.deps)).toMatchObject({ result: 'no-wake' });
  expect(plain.warned.at(-1)).toContain('wake=none');
});

test('an unresolved seat is none plus «모름», a known none says so, and failures or hangs only return a result', async () => {
  const f = fixture();
  expect(await wakeRecipient('UX', 1, { from: 'OP' }, f.deps)).toMatchObject({ wake: 'none', source: 'seat-registry', reason: 'registry-wake-disabled', result: 'no-wake' });
  expect(f.warned.at(-1)).not.toContain('모름');
  expect((await wakeRecipient('GUARDIAN', 2, { from: 'OP' }, f.deps)).result).toBe('wake-deferred'); // cron body: its next tick reads it
  expect(f.warned.at(-1)).not.toContain('모름');
  const failing = fixture({ ptyInjector: async () => async () => { throw new Error('denied'); } });
  expect(await wakeRecipient('OPT', 3, { from: 'OP' }, failing.deps)).toMatchObject({ result: 'failed', reason: 'denied' });
  const hanging = fixture({ timeoutMs: 20, ptyInjector: async () => () => new Promise(() => {}) });
  expect((await wakeRecipient('OPT', 4, { from: 'OP' }, hanging.deps)).result).toBe('timeout');
  // An injection that hung is «unknown» — the window is returned so the next post knocks again.
  const next = fixture({ stateRoot: hanging.deps.stateRoot });
  expect((await wakeRecipient('OPT', 5, { from: 'OP' }, next.deps)).result).toBe('injected');
  // A throwing reporter still yields an outcome, not an exception.
  expect((await wakeRecipient('UX', 6, { from: 'OP' }, fixture({ warn: () => { throw new Error('stderr closed'); } }).deps)).result).toBe('no-wake');
});

test('concurrent posts to one address inject once — the claim is atomic, not read-then-write', async () => {
  const f = fixture();
  const results = await Promise.all([1, 2, 3, 4].map(id => wakeRecipient('OPT', id, { from: 'OP' }, f.deps)));
  expect(results.map(result => result.result).sort()).toEqual(['debounced', 'debounced', 'debounced', 'injected']);
  expect(f.injected).toHaveLength(1);
  // A second deps object (another process) sharing the state root sees the same claim.
  const other = fixture({ stateRoot: f.deps.stateRoot });
  expect((await wakeRecipient('OPT', 5, { from: 'OP' }, other.deps)).result).toBe('debounced');
});

test('a timeout stops a late injection and gives the window back even when the status query never settles', async () => {
  let release: () => void = () => {};
  const slow = fixture({ timeoutMs: 10 }, { wrap: run => async (argv, ms) => {
    if (argv[0] === 'pane' && argv[1] === 'list') await new Promise<void>(resolve => { release = resolve; });
    return run(argv, ms);
  } });
  expect((await wakeRecipient('MK', 1, { from: 'OP' }, slow.deps)).result).toBe('timeout');
  // Source: #35385 hung pane lookup uses a short timeout to verify wake window recovery.
  const hung = fixture({ stateRoot: slow.deps.stateRoot, timeoutMs: 10 }, { wrap: run => (argv, ms) => argv[0] === 'pane' && argv[1] === 'list' ? new Promise(() => {}) : run(argv, ms) });
  expect((await wakeRecipient('MK', 2, { from: 'OP' }, hung.deps)).result).toBe('timeout');
  // The window was returned at the timeout itself — the hung query is never awaited for it.
  const fast = fixture({ stateRoot: slow.deps.stateRoot });
  expect((await wakeRecipient('MK', 3, { from: 'OP' }, fast.deps)).result).toBe('injected');
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(slow.herdr).toEqual([]);
  fast.setTurn('busy');
  expect((await wakeRecipient('OPT', 4, { from: 'OP' }, fast.deps)).result).toBe('busy');
  fast.setTurn('idle');
  expect((await wakeRecipient('OPT', 5, { from: 'OP' }, fast.deps)).result).toBe('injected');
});

test('a turn that becomes busy while the pty module loads gets no injection', async () => {
  let f: ReturnType<typeof fixture>;
  f = fixture({ ptyInjector: async () => { f.setTurn('busy'); return async (id, line) => { f.injected.push([id, line]); }; } });
  expect(await wakeRecipient('OPT', 1, { from: 'OP' }, f.deps)).toMatchObject({ result: 'busy', reason: 'turn=busy' });
  expect(f.injected).toEqual([]);
});

test('a seat name that moves to another pty while the module loads gets no injection', async () => {
  let rows = [{ id: 'tui:1', nickname: 'opt', alive: true, turnState: 'idle' as const }, { id: 'tui:2', nickname: 'old', alive: true, turnState: 'idle' as const }];
  const f = fixture({ listPtys: () => rows, ptyInjector: async () => {
    rows = [{ id: 'tui:1', nickname: 'old', alive: true, turnState: 'idle' }, { id: 'tui:2', nickname: 'opt', alive: true, turnState: 'idle' }];
    return async (id, line) => { f.injected.push([id, line]); };
  } });
  expect(await wakeRecipient('OPT', 1, { from: 'OP' }, f.deps)).toMatchObject({ result: 'busy', reason: 'target-moved:tui:2' });
  expect(f.injected).toEqual([]);
});

test('a herdr pane that changes during the status query gets no injection into the old pane', async () => {
  let pane = 'wJ:p1';
  const f = fixture({ readPane: path => path.endsWith(join('MK', 'herdr.pane')) ? pane : null },
    { wrap: run => async (argv, ms) => {
      const result = await run(argv, ms);
      if (argv[0] === 'pane' && argv[1] === 'list') pane = 'wJ:p9';
      return result;
    } });
  expect(await wakeRecipient('MK', 1, { from: 'OP' }, f.deps)).toMatchObject({ result: 'busy', reason: 'target-moved:local' });
  expect(f.herdr).toEqual([]);
  expect(resolveWake('ALL', f.deps)).toEqual({ wake: 'none', source: 'unresolved', reason: 'topic' });
});

test('a re-resolution that runs past the deadline starts no herdr injection', async () => {
  let reads = 0;
  let now = 1_000_000;
  const f = fixture({ timeoutMs: 3_000, now: () => now, readPane: path => {
    if (!path.endsWith(join('MK', 'herdr.pane'))) return null;
    if (++reads === 2) now += 3_001;
    return 'wJ:p1';
  } });
  expect((await wakeRecipient('MK', 1, { from: 'OP' }, f.deps)).result).toBe('timeout');
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(f.herdr).toEqual([]);
});

test('a slow pty module load past the deadline starts no injection and returns the window', async () => {
  const injected: string[] = [];
  const slow = fixture({ timeoutMs: 10, ptyInjector: async () => {
    await new Promise(resolve => setTimeout(resolve, 40));
    return async (_id, line) => { injected.push(line); };
  } });
  expect((await wakeRecipient('OPT', 1, { from: 'OP' }, slow.deps)).result).toBe('timeout');
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(injected).toEqual([]);
  const fast = fixture({ stateRoot: slow.deps.stateRoot });
  expect((await wakeRecipient('OPT', 2, { from: 'OP' }, fast.deps)).result).toBe('injected');
});

test('separate processes racing for an expired claim produce exactly one winner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'msg-wake-race-'));
  dirs.push(dir);
  const db = join(dir, 'wake-claims.db');
  const start = 10_000_000;
  expect(claimWake(db, 'OPT', start)).not.toBeNull();
  const later = start + WAKE_DEBOUNCE_MS + 1;
  const script = `import { claimWake } from ${JSON.stringify(join(import.meta.dir, 'msg-wake.ts'))};
    console.log(claimWake(${JSON.stringify(db)}, 'OPT', ${later}) ? 'won' : 'lost');`;
  const outputs = await Promise.all(Array.from({ length: 6 }, () => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', chunk => { out += String(chunk); });
    child.on('error', reject);
    child.on('close', () => resolve(out.trim()));
  })));
  expect(outputs.sort()).toEqual(['lost', 'lost', 'lost', 'lost', 'lost', 'won']);
});

test('a human pane without the wake-inject opt-in gets no injection, only msg.wake skipped{reason}', async () => {
  const log = spyOn(debug, 'log');
  try {
    for (const address of ['OPT', 'MK'] as const) {
      const f = fixture({ hasOptIn: () => false });
      const outcome = await wakeRecipient(address, 1, { from: 'UX' }, f.deps);
      expect(outcome).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', optIn: false });
      expect([...f.injected, ...f.herdr]).toEqual([]);
    }
    const skipped = log.mock.calls.filter(call => call[0] === 'msg.wake' && call[1] === 'skipped');
    expect(skipped.map(call => call[2])).toEqual([
      { address: 'OPT', msgId: 1, wake: 'pty-inject', result: 'skipped', reason: 'human-pane-no-opt-in', host: 'local', target: 'tui:1' },
      { address: 'MK', msgId: 1, wake: 'herdr', result: 'skipped', reason: 'human-pane-no-opt-in', host: 'local', target: 'wJ:p1' },
    ]);
  } finally { log.mockRestore(); }
});

test('the opt-in is the seat-folder wake-inject file: present injects once, absent never', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'MK'), { recursive: true });
  writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p1\n');
  const off = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined });
  expect((await wakeRecipient('MK', 1, { from: 'UX' }, off.deps)).result).toBe('skipped');
  expect(off.herdr).toEqual([]);
  writeFileSync(join(seats, 'MK', 'wake-inject'), '');
  const on = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined });
  expect(await wakeRecipient('MK', 2, { from: 'UX' }, on.deps)).toMatchObject({ result: 'injected', optIn: true });
  expect(on.herdr).toEqual([['wJ:p1', wakeLine('UX', 'MK', 2)]]);
});

test('the opt-in is checked after final pane-list status, immediately before Herdr input', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-optin-final-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'MK'), { recursive: true });
  writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p1\n');
  writeFileSync(join(seats, 'MK', 'wake-inject'), '');
  let lists = 0;
  const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined }, { agent: 'claude', wrap: run => async (argv, ms) => {
    const result = await run(argv, ms);
    if (argv[0] === 'pane' && argv[1] === 'list' && ++lists === 2) rmSync(join(seats, 'MK', 'wake-inject'));
    return result;
  } });
  expect(await wakeRecipient('MK', 3, { from: 'UX' }, f.deps)).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', optIn: false });
  expect(f.herdr).toEqual([]);
});

test('a real wake-inject file deleted while waiting means no injection and a skipped log, even if the target moved', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-del-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'MK'), { recursive: true });
  writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p1\n');
  writeFileSync(join(seats, 'MK', 'wake-inject'), '');
  let lists = 0;
  const log = spyOn(debug, 'log');
  try {
    const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined }, { wrap: run => async (argv, ms) => {
      const result = await run(argv, ms);
      if (argv[0] === 'pane' && argv[1] === 'list' && ++lists === 1) {
        rmSync(join(seats, 'MK', 'wake-inject'));
        writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p9\n');
      }
      return result;
    } });
    expect(await wakeRecipient('MK', 1, { from: 'UX' }, f.deps)).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', optIn: false });
    expect(f.herdr).toEqual([]);
    expect(log.mock.calls.filter(call => call[0] === 'msg.wake' && call[1] === 'skipped').map(call => call[2]))
      .toEqual([{ address: 'MK', msgId: 1, wake: 'herdr', result: 'skipped', reason: 'human-pane-no-opt-in', host: 'local', target: 'wJ:p1' }]);
  } finally { log.mockRestore(); }
  // The pty path re-checks the same way after its module load.
  mkdirSync(join(seats, 'OPT'), { recursive: true });
  writeFileSync(join(seats, 'OPT', 'wake-inject'), '');
  let pty: ReturnType<typeof fixture>;
  pty = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined, ptyInjector: async () => {
    rmSync(join(seats, 'OPT', 'wake-inject'));
    return async (id, line) => { pty.injected.push([id, line]); };
  } });
  expect(await wakeRecipient('OPT', 2, { from: 'UX' }, pty.deps)).toMatchObject({ result: 'skipped', optIn: false });
  expect(pty.injected).toEqual([]);
});

test('a directory named wake-inject is not an opt-in', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-dir-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'MK', 'wake-inject'), { recursive: true });
  writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p1\n');
  const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined });
  expect(await wakeRecipient('MK', 1, { from: 'UX' }, f.deps)).toMatchObject({ result: 'skipped', optIn: false });
  expect(f.herdr).toEqual([]);
});

test('pty targets follow the same wake-inject file: named pty and pty.ref inject only with it', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-pty-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'OPT'), { recursive: true });
  mkdirSync(join(seats, 'TC'), { recursive: true });
  writeFileSync(join(seats, 'TC', 'pty.ref'), 'tui:1\n');
  for (const address of ['OPT', 'TC'] as const) {
    const off = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined,
      listPtys: () => [{ id: 'tui:1', nickname: address === 'OPT' ? 'opt' : 'other', alive: true, turnState: 'idle' }] });
    expect((await wakeRecipient(address, 1, { from: 'UX' }, off.deps)).result).toBe('skipped');
    expect(off.injected).toEqual([]);
    writeFileSync(join(seats, address, 'wake-inject'), '');
    const on = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined,
      listPtys: () => [{ id: 'tui:1', nickname: address === 'OPT' ? 'opt' : 'other', alive: true, turnState: 'idle' }] });
    expect(await wakeRecipient(address, 2, { from: 'UX' }, on.deps)).toMatchObject({ result: 'injected', source: 'seat-registry' });
    expect(on.injected).toHaveLength(1);
  }
});

test('the default (no wake-inject anywhere) calls no pty text or herdr input at all', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-default-'));
  dirs.push(seats);
  for (const seat of ['OP', 'TC', 'MK', 'UX', 'OPC', 'OPT']) {
    mkdirSync(join(seats, seat), { recursive: true });
    writeFileSync(join(seats, seat, 'herdr.pane'), `w:${seat}\n`);
  }
  writeFileSync(join(seats, 'TC', 'pty.ref'), 'tui:1\n');
  let ptyCalls = 0;
  let herdrCalls = 0;
  const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined,
    listPtys: () => [{ id: 'tui:1', nickname: 'opt', alive: true, turnState: 'idle' }],
    listHerdrPanes: () => ['OP', 'TC', 'MK', 'UX', 'OPC', 'OPT'].map(seat => ({
      paneId: `w:${seat}`, sessionId: `session-${seat}`, title: `work | ${seat}`, cwd: `/hq/seats/${seat}`, status: 'idle',
    })),
    ptyInjector: async () => async () => { ptyCalls++; },
    herdrRun: async () => { herdrCalls++; return { code: 0, stdout: '', stderr: '' }; } });
  for (const [index, seat] of ['OP', 'TC', 'MK', 'UX', 'OPC', 'OPT'].entries()) {
    expect((await wakeRecipient(seat, index + 1, { from: 'GUARDIAN' }, f.deps)).result).toBe('skipped');
  }
  expect({ ptyCalls, herdrCalls }).toEqual({ ptyCalls: 0, herdrCalls: 0 });
});

test('opt-in and target removed together while waiting still reads as skipped, not a moved target', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-both-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'MK'), { recursive: true });
  writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p1\n');
  writeFileSync(join(seats, 'MK', 'wake-inject'), '');
  const log = spyOn(debug, 'log');
  try {
    let lists = 0;
    const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined }, { wrap: run => async (argv, ms) => {
      const result = await run(argv, ms);
      if (argv[0] === 'pane' && argv[1] === 'list' && ++lists === 1) {
        rmSync(join(seats, 'MK', 'wake-inject'));
        rmSync(join(seats, 'MK', 'herdr.pane'));
      }
      return result;
    } });
    expect(await wakeRecipient('MK', 1, { from: 'UX' }, f.deps)).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', optIn: false });
    expect(f.herdr).toEqual([]);
    mkdirSync(join(seats, 'OPT'), { recursive: true });
    writeFileSync(join(seats, 'OPT', 'wake-inject'), '');
    let pty: ReturnType<typeof fixture>;
    pty = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined, ptyInjector: async () => {
      rmSync(join(seats, 'OPT', 'wake-inject'));
      return async (id, line) => { pty.injected.push([id, line]); };
    } });
    expect((await wakeRecipient('OPT', 2, { from: 'UX' }, pty.deps)).result).toBe('skipped');
    expect(pty.injected).toEqual([]);
    expect(log.mock.calls.filter(call => call[0] === 'msg.wake' && call[1] === 'skipped').map(call => (call[2] as { address: string; reason: string })))
      .toEqual([expect.objectContaining({ address: 'MK', reason: 'human-pane-no-opt-in' }), expect.objectContaining({ address: 'OPT', reason: 'human-pane-no-opt-in' })]);
  } finally { log.mockRestore(); }
});

test('a symlink named wake-inject is not an opt-in, even when it points at a regular file', async () => {
  const seats = mkdtempSync(join(tmpdir(), 'msg-wake-seats-link-'));
  dirs.push(seats);
  mkdirSync(join(seats, 'MK'), { recursive: true });
  writeFileSync(join(seats, 'MK', 'herdr.pane'), 'wJ:p1\n');
  writeFileSync(join(seats, 'real-file'), '');
  symlinkSync(join(seats, 'real-file'), join(seats, 'MK', 'wake-inject'));
  const f = fixture({ seatStateRoot: seats, readPane: undefined, hasOptIn: undefined });
  expect(await wakeRecipient('MK', 1, { from: 'UX' }, f.deps)).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', optIn: false });
  expect(f.herdr).toEqual([]);
});

// ── 미룬 깨움(TUI-H4) — 버리지 않고 미뤘다가 idle 뒤 한 번 ─────────────────────

const pendingEvents = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.filter(call => call[0] === 'loops.msg-wake').map(call => [call[1], (call[2] as { seat: string; count: number }).seat, (call[2] as { count: number }).count]);

test('a wake that meets a busy TUI is deferred, then redelivered exactly once after the turn is recorded idle', async () => {
  const f = fixture();
  const log = spyOn(debug, 'log');
  try {
    f.setTurn('busy');
    expect((await wakeRecipient('OPT', 11, { from: 'OP' }, f.deps)).result).toBe('busy');
    expect(pendingEvents(log)).toEqual([['deferred', 'OPT', 1]]);
    // 아직 턴 중 — 그대로 미룸(주입 0 · 로그 0).
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'waiting', count: 1, reason: 'turn=busy' }]);
    expect(f.injected).toEqual([]);
    f.setTurn('idle');
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 1 }]);
    expect(f.injected).toEqual([['tui:1', '[우편 깨움 · 미룬 1통] OP → OPT #11 — eln msg list --to OPT 로 읽고 처리']]);
    expect(pendingEvents(log)).toEqual([['deferred', 'OPT', 1], ['redelivered', 'OPT', 1]]);
    // 한 번만 — 다음 틱은 할 일이 없다.
    f.advance(WAKE_DEBOUNCE_MS);
    expect(await redeliverPendingWakes(f.deps)).toEqual([]);
    expect(f.injected).toHaveLength(1);
  } finally { log.mockRestore(); }
});

test('AUTO-WAKE-EXPANSION: a failed first PTY wake checks unread mail before bounded recovery', async () => {
  for (const unread of [0, 1, null]) {
    let fail = true;
    const injected: string[] = [];
    const f = fixture({
      readUnread: () => unread,
      ptyInjector: async () => async (_id, line) => {
        if (fail) throw new Error('temporary PTY failure');
        injected.push(line);
      },
    });
    expect(await wakeRecipient('OPT', 11, { from: 'OP' }, f.deps)).toMatchObject({ result: 'failed' });
    fail = false;
    if (unread === 0) {
      expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'dropped-read', count: 1 }]);
      expect(injected).toEqual([]);
    } else {
      f.setTurn('busy');
      expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'waiting', count: 1, reason: 'turn=busy' }]);
      expect(injected).toEqual([]);
      f.setTurn('idle');
      expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 1 }]);
      expect(injected).toEqual(['[우편 깨움 · 미룬 1통] OP → OPT #11 — eln msg list --to OPT 로 읽고 처리']);
    }
    expect(await redeliverPendingWakes(f.deps)).toEqual([]);
  }
});

test('AUTO-WAKE-EXPANSION: first-failure recovery honors revoked consent and retry cap', async () => {
  let optIn = true;
  const f = fixture({ hasOptIn: () => optIn, readUnread: () => 1, ptyInjector: async () => async () => { throw new Error('PTY unavailable'); } });
  expect((await wakeRecipient('OPT', 12, { from: 'OP' }, f.deps)).result).toBe('failed');
  for (let attempt = 1; attempt < MAX_REDELIVER_ATTEMPTS; attempt++) {
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'failed', count: 1, reason: 'PTY unavailable' }]);
  }
  expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'gave-up', count: 1,
    reason: `attempts>=${MAX_REDELIVER_ATTEMPTS}:PTY unavailable` }]);
  expect(await redeliverPendingWakes(f.deps)).toEqual([]);
  await wakeRecipient('OPT', 13, { from: 'OP' }, f.deps);
  optIn = false;
  expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'gave-up', count: 1, reason: 'human-pane-no-opt-in' }]);
});

test('several posts inside the debounce window fold into one redelivery that waits for the window too', async () => {
  const f = fixture();
  expect((await wakeRecipient('OPT', 20, { from: 'OP' }, f.deps)).result).toBe('injected');
  expect((await wakeRecipient('OPT', 21, { from: 'OP' }, f.deps)).result).toBe('debounced');
  expect((await wakeRecipient('OPT', 22, { from: 'MK' }, f.deps)).result).toBe('debounced');
  // idle 이어도 5분 창 안이면 버림이 아니라 미룸.
  expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'waiting', count: 2, reason: 'debounced' }]);
  expect(f.injected).toHaveLength(1);
  f.advance(WAKE_DEBOUNCE_MS);
  expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 2 }]);
  expect(f.injected.at(-1)).toEqual(['tui:1', '[우편 깨움 · 미룬 2통] MK → OPT #21..#22 — eln msg list --to OPT 로 읽고 처리']);
  f.advance(WAKE_DEBOUNCE_MS);
  expect(await redeliverPendingWakes(f.deps)).toEqual([]);
  expect(f.injected).toHaveLength(2);
});

test('a fresh injected wake absorbs what was pending; the poller only re-knocks its own pty', async () => {
  const f = fixture();
  f.setTurn('busy');
  await wakeRecipient('OPT', 30, { from: 'OP' }, f.deps);
  expect(await redeliverPendingWakes(f.deps, { target: 'tui:other' })).toEqual([]);
  f.setTurn('idle');
  expect((await wakeRecipient('OPT', 31, { from: 'OP' }, f.deps)).result).toBe('injected');
  f.advance(WAKE_DEBOUNCE_MS);
  expect(await redeliverPendingWakes(f.deps)).toEqual([]);
  expect(f.injected).toEqual([['tui:1', wakeLine('OP', 'OPT', 31)]]);
});

test('failed re-knocks count toward the cap and then give up; a stale deferral gives up by TTL', async () => {
  let fail = true;
  const f = fixture({ ptyInjector: async () => async () => { if (fail) throw new Error('denied'); } });
  const log = spyOn(debug, 'log');
  try {
    f.setTurn('busy');
    await wakeRecipient('OPT', 40, { from: 'OP' }, f.deps);
    f.setTurn('idle');
    for (let i = 1; i < MAX_REDELIVER_ATTEMPTS; i++) {
      expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'failed', count: 1, reason: 'denied' }]);
    }
    // 상한째 실패는 «그 틱에» gave-up 으로 닫힌다.
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'gave-up', count: 1, reason: `attempts>=${MAX_REDELIVER_ATTEMPTS}:denied` }]);
    expect(pendingEvents(log).at(-1)).toEqual(['gave-up', 'OPT', 1]);
    expect(await redeliverPendingWakes(f.deps)).toEqual([]);
    fail = false;
    f.setTurn('busy');
    await wakeRecipient('OPT', 41, { from: 'OP' }, f.deps);
    f.advance(PENDING_WAKE_TTL_MS + 1);
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'gave-up', count: 1, reason: 'ttl' }]);
    // 폴러가 없어도(TUI 가 안 돌아옴) 다음 post 가 낡은 줄을 거둔다.
    await wakeRecipient('OPT', 42, { from: 'OP' }, f.deps);
    f.advance(PENDING_WAKE_TTL_MS + 1);
    const before = pendingEvents(log).length;
    await wakeRecipient('COORDINATOR', 43, { from: 'OP' }, f.deps);
    expect(pendingEvents(log).slice(before)).toEqual([['gave-up', 'OPT', 1]]);
    expect(await redeliverPendingWakes(f.deps)).toEqual([]);
  } finally { log.mockRestore(); }
});

test('the test universe never records or redelivers deferrals; the poller re-knocks on its tick', async () => {
  const log = spyOn(debug, 'log');
  try {
    const f = fixture();
    f.setTurn('busy');
    expect((await wakeRecipient('OPT', 51, { from: 'OP' }, f.deps)).result).toBe('busy');
    expect(pendingEvents(log)).toEqual([['deferred', 'OPT', 1]]);
    // A recorded pending wake survives a not-live poll without injection or deletion.
    expect(await redeliverPendingWakes({ ...f.deps, live: false })).toEqual([]);
    expect(await redeliverPendingWakes({ ...f.deps, live: false })).toEqual([]);
    expect(f.injected).toEqual([]);
    expect(pendingEvents(log)).toEqual([['deferred', 'OPT', 1], ['skip', undefined, undefined]]);
    expect(log.mock.calls.filter(call => call[0] === 'loops.msg-wake' && call[1] === 'skip').map(call => call[2]))
      .toEqual([{ reason: 'not-live' }]);
    f.setTurn('idle');
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 1 }]);
    expect(f.injected).toEqual([['tui:1', redeliverLine({ address: 'OPT', last_from: 'OP', first_msg_id: 51, last_msg_id: 51, count: 1 })]]);
    expect(pendingEvents(log)).toEqual([['deferred', 'OPT', 1], ['skip', undefined, undefined], ['redelivered', 'OPT', 1]]);

    const isolated = fixture({ live: false });
    isolated.setTurn('busy');
    expect((await wakeRecipient('OPT', 50, { from: 'OP' }, isolated.deps)).result).toBe('skipped-test-universe');
    expect(await redeliverPendingWakes(isolated.deps)).toEqual([]);
    expect(isolated.injected).toEqual([]);
    expect(await redeliverPendingWakes({ ...isolated.deps, live: true })).toEqual([]);
    const poller = fixture();
    poller.setTurn('busy');
    await wakeRecipient('OPT', 52, { from: 'OP' }, poller.deps);
    poller.setTurn('idle');
    const stop = startPendingWakePoller('tui:1', poller.deps, 5);
    try {
      for (let i = 0; i < 100 && poller.injected.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5));
    } finally { stop(); }
    expect(poller.injected).toEqual([['tui:1', redeliverLine({ address: 'OPT', last_from: 'OP', first_msg_id: 52, last_msg_id: 52, count: 1 })]]);
    // The module latch emits one skip only, even after more not-live polls.
    expect(pendingEvents(log).filter(event => event[0] === 'skip')).toEqual([['skip', undefined, undefined]]);
  } finally { log.mockRestore(); }
});

test('a slow fresh wake only absorbs what was stored before it — a later deferral survives and is redelivered', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const injected: string[] = [];
  const f = fixture({ ptyInjector: async () => async (_id, line) => { injected.push(line); if (injected.length === 1) await gate; } });
  // B(#60) 주입이 끝나기 전에 A(#61) 가 창에 막혀 미뤄진다 — B 의 늦은 정리가 A 를 지우면 안 된다.
  const slow = wakeRecipient('OPT', 60, { from: 'OP' }, { ...f.deps, timeoutMs: 5_000 });
  for (let i = 0; i < 100 && injected.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 1));
  expect((await wakeRecipient('OPT', 61, { from: 'MK' }, f.deps)).result).toBe('debounced');
  release();
  expect((await slow).result).toBe('injected');
  f.advance(WAKE_DEBOUNCE_MS);
  expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 1 }]);
  expect(injected.at(-1)).toBe('[우편 깨움 · 미룬 1통] MK → OPT #61 — eln msg list --to OPT 로 읽고 처리');
});

test('concurrent deferrals that land in reverse id order still show the id range and the newest sender', async () => {
  const f = fixture();
  f.setTurn('busy');
  await wakeRecipient('OPT', 72, { from: 'MK' }, f.deps);
  await wakeRecipient('OPT', 71, { from: 'OP' }, f.deps);
  f.setTurn('idle');
  expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 2 }]);
  expect(f.injected).toEqual([['tui:1', '[우편 깨움 · 미룬 2통] MK → OPT #71..#72 — eln msg list --to OPT 로 읽고 처리']]);
});

test('a new letter merged during the capped failing re-knock is not given up — it gets fresh attempts', async () => {
  let fail = true;
  let merge = false;
  const injected: string[] = [];
  const holder: { f?: ReturnType<typeof fixture> } = {};
  const f = fixture({ ptyInjector: async () => async (_id, line) => {
    if (merge) { merge = false; holder.f!.setTurn('busy'); await wakeRecipient('OPT', 81, { from: 'MK' }, holder.f!.deps); holder.f!.setTurn('idle'); }
    if (fail) throw new Error('denied');
    injected.push(line);
  } });
  holder.f = f;
  const log = spyOn(debug, 'log');
  try {
    f.setTurn('busy');
    await wakeRecipient('OPT', 80, { from: 'OP' }, f.deps);
    f.setTurn('idle');
    for (let i = 1; i < MAX_REDELIVER_ATTEMPTS; i++) await redeliverPendingWakes(f.deps);
    merge = true;
    // 상한째 실패 — 그러나 그 사이 #81 이 합쳐져 묶음이 바뀌었다: gave-up 기록 0 · 줄은 남는다.
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'waiting', count: 1, reason: 'batch-changed' }]);
    expect(pendingEvents(log).filter(event => event[0] === 'gave-up')).toEqual([]);
    fail = false;
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 2 }]);
    expect(injected).toEqual(['[우편 깨움 · 미룬 2통] MK → OPT #80..#81 — eln msg list --to OPT 로 읽고 처리']);
  } finally { log.mockRestore(); }
});

// ── H4-FOLLOW ③ — 재두드림 전에 미읽음을 잰다(10-16 OPT 가 이미 ack 한 #9250 재두드림) ──

test('a deferred wake whose letters were already read (unread 0) is dropped, not re-knocked — dropped-read', async () => {
  let unread: number | null = 0;
  const f = fixture({ readUnread: () => unread });
  const log = spyOn(debug, 'log');
  try {
    f.setTurn('busy');
    await wakeRecipient('OPT', 90, { from: 'OP' }, f.deps);
    f.setTurn('idle');
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'dropped-read', count: 1 }]);
    expect(f.injected).toEqual([]);
    expect(pendingEvents(log)).toEqual([['deferred', 'OPT', 1], ['dropped-read', 'OPT', 1]]);
    // 줄이 지워졌다 — 다음 틱은 할 일이 없다.
    expect(await redeliverPendingWakes(f.deps)).toEqual([]);
    // 반증: 미읽음 > 0 이면 그대로 재두드림 · «모름»(null)도 지우지 않는다.
    for (const value of [2, null]) {
      unread = value;
      f.setTurn('busy');
      await wakeRecipient('OPT', 91, { from: 'OP' }, f.deps);
      f.setTurn('idle');
      f.advance(WAKE_DEBOUNCE_MS);
      expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'redelivered', count: 1 }]);
    }
    expect(f.injected).toHaveLength(2);
  } finally { log.mockRestore(); }
});

test('without an injected reader the re-knock reads the real msg ledger beside the claims db', async () => {
  const f = fixture();
  mkdirSync(join(f.deps.stateRoot!, 'msg'), { recursive: true });
  const store = new MsgStore(join(f.deps.stateRoot!, 'msg', 'messages.db'));
  try {
    const posted = store.post({ from: 'OP', to: 'OPT', body: 'hello' });
    f.setTurn('busy');
    await wakeRecipient('OPT', posted.id, { from: 'OP' }, f.deps);
    store.ack('OPT', posted.id);
    f.setTurn('idle');
    expect(await redeliverPendingWakes(f.deps)).toEqual([{ seat: 'OPT', result: 'dropped-read', count: 1 }]);
    expect(f.injected).toEqual([]);
  } finally { store.close(); }
});

test('message wake relies on pane-list supported-agent idle status', async () => {
  const f = fixture({}, { agent: 'claude' });
  const ok = await wakeRecipient('MK', 41, { from: 'OP' }, f.deps);
  expect(ok.result).toBe('injected');
  expect(f.herdr).toHaveLength(1);
  f.advance(WAKE_DEBOUNCE_MS);
  f.setPane('working');
  const busy = await wakeRecipient('MK', 42, { from: 'OP' }, f.deps);
  expect(busy).toMatchObject({ result: 'busy', reason: 'agent_status=working' });
  expect(f.herdr).toHaveLength(1);
});

test('OP 11-17: runtime=eln ⊕ autowake → no typing into the pane; without autowake or with fallback → one knock', async () => {
  const seat = (runtime?: 'eln' | 'claude-code' | 'codex') => ({ status: 'ready' as const, registry: { version: 1 as const, seats: [
    { address: 'HAND-X', host: 'local', target: 'wJ:p1', wake: 'herdr' as const, replyBody: 'agent' as const, optIn: true, ...(runtime ? { runtime } : {}) },
  ] } });
  const autowake = (path: string) => path.endsWith(join('HAND-X', 'autowake'));
  const eln = fixture({ readRegistry: () => seat('eln'), hasOptIn: autowake, listHerdrPanes: () => [{ paneId: 'wJ:p1', status: 'idle' }] });
  expect(resolveWake('HAND-X', eln.deps)).toMatchObject({ wake: 'herdr', runtime: 'eln', delivery: 'adapter', session: 'wJ:p1' });
  expect(await wakeRecipient('HAND-X', 1, { from: 'OP' }, eln.deps)).toMatchObject({ result: 'eln-mail-watch', reason: IDLE_WATCH_WAKE });
  expect(eln.herdr).toEqual([]);
  // 60초 안전망 — 내용 없이 «우편 확인» 한 줄.
  expect((await wakeRecipient('HAND-X', 1, { from: 'OP', fallback: true }, eln.deps)).result).toBe('injected');
  expect(eln.herdr).toEqual([['wJ:p1', fallbackWakeLine('HAND-X')]]);
  expect(fallbackWakeLine('HAND-X')).not.toContain('OP');
  // ELN-SEAT-LIVE 11-18: autowake 가 없어도 eln TUI 는 자리 우편 알림 큐로 받는다 → 타이핑 0(한 우편 두 턴 금지) · 안전망은 그대로.
  const noWatch = fixture({ readRegistry: () => seat('eln'), hasOptIn: () => false, listHerdrPanes: () => [{ paneId: 'wJ:p1', status: 'idle' }] });
  expect(await wakeRecipient('HAND-X', 2, { from: 'OP' }, noWatch.deps)).toMatchObject({ result: 'eln-mail-watch', reason: 'eln-seat-mail-queue' });
  expect(noWatch.herdr).toEqual([]);
  expect((await wakeRecipient('HAND-X', 2, { from: 'OP', fallback: true }, noWatch.deps)).result).toBe('injected');
  expect(noWatch.herdr).toHaveLength(1);
  // claude-code 는 늘 깨운다.
  const cc = fixture({ readRegistry: () => seat('claude-code'), hasOptIn: autowake, listHerdrPanes: () => [{ paneId: 'wJ:p1', status: 'idle' }] });
  expect(resolveWake('HAND-X', cc.deps)).toMatchObject({ runtime: 'external-cli' });
  expect((await wakeRecipient('HAND-X', 3, { from: 'OP' }, cc.deps)).result).toBe('injected');
});

test('registry runtime column: v1 files without it stay valid · bad value refused · register writes and keeps it', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-registry-runtime-'));
  dirs.push(root);
  const path = join(root, 'seat-registry.json');
  expect(readSeatRegistry(path, JSON.stringify({ version: 1, seats: [{ address: 'A', host: 'local', target: 'w:p', wake: 'herdr', replyBody: 'agent', optIn: true }] })).status).toBe('ready');
  expect(readSeatRegistry(path, JSON.stringify({ version: 1, seats: [{ address: 'A', host: 'local', target: 'w:p', wake: 'herdr', replyBody: 'agent', optIn: true, runtime: 'gpt' }] })))
    .toMatchObject({ status: 'invalid', reason: 'seats[0].runtime must be eln, claude-code or codex' });
  const deps = { seatStateRoot: root, registryPath: path } as WakeDeps;
  registerSeatPaneAddress({ address: 'HAND-X', paneId: 'w4:pB', host: 'local', enableWake: true, runtime: 'eln' }, deps);
  registerSeatPaneAddress({ address: 'HAND-X', paneId: 'w4:pB', host: 'local' }, deps); // runtime 생략 = 유지
  const read = readSeatRegistry(path);
  expect(read.status === 'ready' && read.registry.seats.find(s => s.address === 'HAND-X')).toMatchObject({ runtime: 'eln', target: 'w4:pB', optIn: true });
});

test('TC ② wake=none says whether the receiving body is known: registered/not wakeable · own inbox watch · not found', () => {
  expect(wakeNoneNotice({ source: 'seat-registry', host: 'mshq', target: 'w4:pB', optIn: true }, false)).toBe(`${NO_WAKE_NOTICE} (wake=none · 받는 몸 확인됨: seat-registry mshq · 깨울 길 없음)`);
  expect(wakeNoneNotice({ source: 'seat-registry' }, true)).toBe(`${NO_WAKE_NOTICE} (wake=${IDLE_WATCH_WAKE} · 받는 몸: 자기 우편 감시 opt-in 확인됨 · 살아 있음은 따로 잼)`);
  expect(wakeNoneNotice({ source: 'unresolved', reason: 'seat-registry-missing:candidates=0' }, false))
    .toBe(`${NO_WAKE_NOTICE} (wake=none · 받는 몸 모름: 등록부·pane 에서 못 찾음 — seat-registry-missing:candidates=0)`);
  // #38314 REVIEW ①: placeholder rows are «모름», never a false «확인됨».
  expect(wakeNoneNotice({ source: 'seat-registry', host: 'unknown', optIn: false }, false)).toContain('받는 몸 모름: seat-registry 자리표시 줄');
  expect(wakeNoneNotice({ source: 'seat-registry', host: 'local', optIn: false }, false)).toContain('받는 몸 모름');
  // #38314 ②: a loop-table address names its own policy.
  expect(wakeNoneNotice({ source: 'loop-table' , target: 'x:y', optIn: true }, false)).toContain('받는 몸: 루프 주소');
});

test('#38314 REVIEW ①④ — through wakeRecipient: a registered wake=none seat with a pane is «확인됨»; a placeholder row is «모름»', async () => {
  const registry = (seats: unknown[]) => () => ({ status: 'ready' as const, registry: { version: 1 as const, seats: seats as never } });
  const known = fixture({ readRegistry: registry([{ address: 'HAND-K', host: 'mshq', target: 'w4:pB', wake: 'none', replyBody: 'agent', optIn: true }]), hasOptIn: () => false });
  expect((await wakeRecipient('HAND-K', 1, { from: 'OP' }, known.deps)).result).toBe('no-wake');
  expect(known.warned.at(-1)).toContain('받는 몸 확인됨: seat-registry mshq');
  const placeholder = fixture({ readRegistry: registry([{ address: 'HAND-P', host: 'unknown', wake: 'none', replyBody: 'none', optIn: false }]), hasOptIn: () => false });
  expect((await wakeRecipient('HAND-P', 1, { from: 'OP' }, placeholder.deps)).result).toBe('no-wake');
  expect(placeholder.warned.at(-1)).toContain('받는 몸 모름: seat-registry 자리표시 줄 — host unknown · pane 없음');
});

test('registered opted-in unknown pane defers when full composer emptiness cannot be proven', async () => {
  let opted = true; const pid = 42; const calls: string[] = []; const submissions: string[] = [];
  const readRegistry: WakeDeps['readRegistry'] = () => ({ status: 'ready', registry: { version: 1, seats: [
    { address: 'UNKNOWN-X', host: 'local', target: 'wJ:p1', wake: 'herdr', replyBody: 'agent', optIn: opted },
  ] } });
  const f = fixture({ readRegistry, listHerdrPanes: () => [{ paneId: 'wJ:p1', status: 'unknown' }], herdrRun: async argv => {
    calls.push(argv[1]!);
    const stdout = argv[1] === 'process-info' ? JSON.stringify({ result: { type: 'pane_process_info', process_info: { pane_id: 'wJ:p1', foreground_processes: [{ pid, name: 'eln', argv: ['eln'] }] } } })
      : argv[1] === 'read' ? '❯ \n' : JSON.stringify({ result: { panes: [{ pane_id: 'wJ:p1', agent_status: 'unknown' }] } });
    if (argv[1] === 'run') submissions.push(argv[3]!);
    return { code: 0, stdout, stderr: '' };
  } });
  expect(await wakeRecipient('UNKNOWN-X', 1, { from: 'OP' }, f.deps)).toMatchObject({ result: 'wake-deferred', reason: 'pane-status-unknown:candidates=1' });
  expect(calls).toEqual([]);
  expect(submissions).toEqual([]);
  expect(f.warned).toEqual(['깨움 보류 · 상태 unknown · 자동 재시도 없음(보낸 이가 직접 확인) (UNKNOWN-X · pane-status-unknown:candidates=1)']);
  f.advance(WAKE_DEBOUNCE_MS); opted = false;
  expect((await wakeRecipient('UNKNOWN-X', 2, { from: 'OP' }, f.deps)).result).not.toBe('injected');
  expect(submissions).toHaveLength(0);
});

test('herdr re-resolution live to unknown defers and warns without submitting', async () => {
  for (const address of ['MK', 'pane:wJ:p1']) {
    let status = 'idle'; let lists = 0;
    const f = fixture({ timeoutMs: 3000, listHerdrPanes: () => [
      { paneId: 'wJ:p1', title: 'workspace | MK', cwd: '/tmp/seats/MK', status },
    ] }, { wrap: run => async (argv, ms) => {
      const result = await run(argv, ms);
      if (argv[0] === 'pane' && argv[1] === 'list' && ++lists === 2) status = 'unknown';
      return result;
    } });
    expect(await wakeRecipient(address, 1, { from: 'OP' }, f.deps)).toMatchObject({
      result: 'wake-deferred', source: 'unresolved', reason: 'pane-status-unknown:candidates=1',
    });
    expect(lists).toBe(2);
    expect(f.herdr).toEqual([]);
    expect(f.warned).toEqual([`깨움 보류 · 상태 unknown · 자동 재시도 없음(보낸 이가 직접 확인) (${address} · pane-status-unknown:candidates=1)`]);
  }
});

test('herdr agent_unknown overrides stale idle status and reports no automatic retry', async () => {
  const calls: string[] = [];
  const f = fixture({ herdrRun: async argv => {
    calls.push(argv[1]!);
    const agent = calls.length === 1 ? 'elanous' : 'unsupported';
    return { code: 0, stdout: JSON.stringify({ result: { panes: [{ pane_id: 'wJ:p1', agent, agent_status: 'idle' }] } }), stderr: '' };
  } });
  expect(await wakeRecipient('MK', 1, { from: 'OP' }, f.deps)).toMatchObject({ result: 'busy', reason: 'agent_status=unknown' });
  expect(calls).toEqual(['list', 'list']);
  expect(f.warned).toEqual(['깨움 보류 · 상태 unknown · 자동 재시도 없음(보낸 이가 직접 확인) (MK · agent_status=unknown)']);
});
