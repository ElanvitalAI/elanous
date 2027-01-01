// els end to end: `side serve` is the one owner process; `side ls/new/read/send` are separate client processes.
import { afterAll, afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestEls } from '../els/client.js';
import { attachRemote } from '../els/remote-attach-client.js';
import { elsSocketPath } from '../els/server.js';
import { reapStateRootHolders } from '../els/test-support/els-process-guard.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { buildUpdateAllDeps } from './els-cli.js';

// 출처: a fresh `elanous` process boots, loads the journal and binds the socket in a few seconds on the gate hosts.
const SERVE_READY_MS = 20_000;
// 출처: the whole one-owner scenario (three serves, a dozen client calls) finishes well inside this on the gate hosts.
const SERVE_LIFETIME_MS = 120_000;

// Gate runners can omit SHELL. Holder login-env capture fails closed without it; give every
// server (including the capability probe and auto-start) the same login shell as other real-PTY tests.
const shellWasMissing = process.env.SHELL === undefined;
if (shellWasMissing) process.env.SHELL = process.platform === 'darwin' ? '/bin/zsh' : existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
afterAll(() => { if (shellWasMissing) delete process.env.SHELL; });

const dirs: string[] = [];
const stops: AbortController[] = [];
const serverExits: Promise<number>[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop.abort();
  await Promise.allSettled(serverExits.splice(0));
  for (const dir of dirs.splice(0)) {
    await reapStateRootHolders(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

// A Unix socket path is limited (~104 bytes): under a long TMPDIR the state dirs go to /tmp.
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const tempDir = (prefix: string) => { const dir = mkdtempSync(join(SOCKET_SAFE_TMP, prefix)); dirs.push(dir); return dir; };

/** Start `side serve` for `state` (through simCli) and wait until it listens or exits with its refusal.
 *  `kill()` SIGKILLs its process group: the server dies without removing its socket. */
async function serve(state: string, extra: string[] = [], env: Record<string, string> = {}): Promise<{ kill: () => void; exited: Promise<number>; output: () => string }> {
  const stop = new AbortController();
  stops.push(stop);
  let text = '';
  const run = simCli(['side', 'serve', ...extra], {
    mode: 'spawn', allowPaths: [['side']], stateRoot: state, cwd: state, env: { NODE_ENV: 'development', HERDR_ENV: '', ...env },
    signal: stop.signal, killSignal: 'SIGKILL', timeoutMs: SERVE_LIFETIME_MS, onStdout: (chunk) => { text += chunk; },
  });
  let exitCode: number | undefined;
  const exited = run.then((result) => { text += result.stderr; exitCode = result.exitCode; return result.exitCode; });
  serverExits.push(exited);
  const deadline = Date.now() + SERVE_READY_MS;
  while (Date.now() < deadline && !text.includes('listening on') && exitCode === undefined) await Bun.sleep(50);
  return { kill: () => stop.abort(), exited, output: () => text };
}

const side = (state: string, cwd: string, args: string[], env: Record<string, string> = {}) => simCli(['side', ...args], {
  mode: 'spawn', allowPaths: [['side']], stateRoot: state, cwd, env: { NODE_ENV: 'development', HERDR_ENV: '', ...env },
});

/** The person's credential on one server: the explicit `seat-set OP` act (JUD #39057 ⓒ1③) presented with the server's
 *  owner token (the 0600 owner-token file next to the socket), and that token in the client's env afterwards — a
 *  token-less `send` is denied at the door (#39143), so the sends in the scenario below present the real owner
 *  credential of the server they talk to (a new server = a new token). */
async function asOwner(state: string): Promise<Record<string, string>> {
  const token = readFileSync(join(state, 'els', 'owner-token'), 'utf8').trim();
  const before = process.env.ELANOUS_ELS_OWNER_TOKEN;
  process.env.ELANOUS_ELS_OWNER_TOKEN = token;
  try {
    const seated = await requestEls(elsSocketPath(state), { op: 'seat-set', seat: 'OP' });
    expect(seated.exitCode, seated.message).toBe(0);
  } finally {
    if (before === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN; else process.env.ELANOUS_ELS_OWNER_TOKEN = before;
  }
  return { ELANOUS_ELS_OWNER_TOKEN: token };
}

test('side ui lint exits 0 on valid UI and 1 on lint failure', async () => {
  const state = tempDir('els-lint-');
  const invalid = join(state, 'invalid.yaml');
  writeFileSync(invalid, 'component: bad@1\nbody:\n  - button: { label: x, key: z, onClick: { emit: sim.nope } }\n');
  const valid = await side(state, state, ['ui', 'lint', join(import.meta.dir, '../../graphs/ui/screens/elan-sim.yaml')]);
  const bad = await side(state, state, ['ui', 'lint', invalid]);
  expect(valid.exitCode).toBe(0);
  expect(valid.stdout).toContain('elan-sim@1');
  expect(bad.exitCode).toBe(1);
  expect(bad.stderr).toContain('[unknown-verb]');
}, SERVE_LIFETIME_MS);

test('no server: the CLI says so and writes nothing', async () => {
  const state = tempDir('els-none-');
  const listed = await side(state, state, ['ls']);
  expect(listed.exitCode).toBe(1);
  expect(listed.stderr).toContain('els serve');
  expect(existsSync(join(state, 'els', 'journal.json'))).toBe(false);
});

test('one owner: new/send/read go through the server, a second serve is refused, a dead server is replaced and the pane keeps its cwd', async () => {
  const state = tempDir('els-owner-');
  // The journal records the pane's real cwd (the PTY child's getcwd resolves /tmp → /private/tmp on macOS — cf. folder below).
  const cwd = realpathSync(tempDir('els-cwd-'));
  const first = await serve(state);
  expect(first.output()).toContain('listening on');
  // Before the refused second serve below: that start rewrites the owner-token file, so the live server's token is read now.
  const firstOwner = await asOwner(state);

  // Concurrent serve while one answers: refused, the first keeps serving.
  const second = await serve(state);
  expect(await second.exited).toBe(1);
  expect(second.output()).toContain('already answers');

  const created = await side(state, cwd, ['new', '--ws', 'HQ', '--cwd', cwd, '--', 'sh']);
  expect(created.exitCode, created.stderr).toBe(0);
  const pane = (JSON.parse(created.stdout) as { pane: string }).pane;
  const firstSend = await side(state, cwd, ['send', pane, 'echo els-hi\n'], firstOwner);
  expect(firstSend.exitCode, firstSend.stderr).toBe(0);
  let screen = '';
  for (let attempt = 0; attempt < 40 && !screen.includes('els-hi'); attempt += 1) {
    screen = (await side(state, cwd, ['read', pane])).stdout;
    if (!screen.includes('els-hi')) await Bun.sleep(100);
  }
  expect(screen).toContain('els-hi');

  // The owner dies without cleaning up: its socket file stays; nobody answers on it.
  first.kill();
  await first.exited;
  expect(existsSync(join(state, 'els', 'els.sock'))).toBe(true);
  expect((await side(state, cwd, ['ls'])).stderr).toContain('els serve');

  // Restart: a new serve clears the dead socket; D1a #39136 holder 입양 — the holder keeps the child alive and the replacement server adopts it (ptyId 'h:<pane>'); the pane keeps its cwd and live screen.
  const third = await serve(state);
  expect(third.output()).toContain('listening on');
  const listed = JSON.parse((await side(state, cwd, ['ls'])).stdout) as { panes: { pane: string; cwd: string; ptyId: string; state: string }[] };
  // D1a #39136 holder 입양: 교체 서버가 자식을 입양한다 — pane·cwd 그대로, ptyId 비어 있지 않음, state는 실제 관측값(idle|working)만 허용.
  expect(listed.panes.map((row) => [row.pane, row.cwd])).toEqual([[pane, cwd]]);
  const adoptedPty: unknown = listed.panes[0]!.ptyId;
  expect(typeof adoptedPty).toBe('string');   // runtime check — the cast above proves nothing, and null/undefined must fail
  expect(adoptedPty).toMatch(/^.+$/);          // non-empty (toMatch refuses a non-string outright)
  expect(['idle', 'working']).toContain(listed.panes[0]!.state);
  expect((await side(state, cwd, ['read', pane])).stdout).toContain('els-hi');
  const thirdOwner = await asOwner(state);   // the replacement server minted its own owner token
  const thirdSend = await side(state, cwd, ['send', pane, 'x'], thirdOwner);
  expect(thirdSend.exitCode, thirdSend.stderr).toBe(0);
}, 120_000);

test('a state dir too deep for a Unix socket is reported by serve and by the CLI', async () => {
  const state = join(tempDir('els-deep-'), 'd'.repeat(120));
  mkdirSync(state, { recursive: true });
  const listed = await side(state, state, ['ls']);
  expect(listed.exitCode).toBe(1);
  expect(listed.stderr).toContain('too deep for a Unix socket');
  const server = await serve(state);
  expect(await server.exited).toBe(1);
  expect(server.output()).toContain('too deep for a Unix socket');
});

/** A free loopback port (bound and released; the serve under test binds it right after). */
const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
});

test('stage 2: ls and read reach a registered host through its read window; a host that stops answering stays listed as down', async () => {
  const hostA = tempDir('els-a-');
  const hostB = tempDir('els-b-');
  const port = await freePort();
  const b = await serve(hostB, ['--http', `127.0.0.1:${port}`], { ELANOUS_ELS_HOST: 'hostb' });
  expect(b.output()).toContain('listening on');
  const a = await serve(hostA, [], { ELANOUS_ELS_HOST: 'hosta' });
  expect(a.output()).toContain('listening on');
  const bOwner = await asOwner(hostB);   // host B's door (#39143): its mutating `send` presents B's owner token
  const sideAt = (state: string, args: string[], host: string, env: Record<string, string> = {}) => simCli(['side', ...args], {
    mode: 'spawn', allowPaths: [['side']], stateRoot: state, cwd: state, env: { NODE_ENV: 'development', HERDR_ENV: '', ELANOUS_ELS_HOST: host, ...env },
  });
  // A pane on host B, with something on its screen.
  const created = await sideAt(hostB, ['new', '--ws', 'GATE', '--cwd', hostB, '--', 'sh'], 'hostb');
  expect(created.exitCode, created.stderr).toBe(0);
  const bPane = JSON.parse(created.stdout) as { address: string; pane: string };
  const sent = await sideAt(hostB, ['send', bPane.pane, "printf '%s%s\\n' from-host- b"], 'hostb', bOwner);
  expect(sent.exitCode, sent.stderr).toBe(0);
  // Host A registers B (and a public URL, which is rejected).
  mkdirSync(join(hostA, 'els'), { recursive: true });
  writeFileSync(join(hostA, 'els', 'hosts.json'), JSON.stringify({ hosts: [
    { name: 'hostb', baseUrl: `http://127.0.0.1:${port}` }, { name: 'pub', baseUrl: 'https://example.com' }] }));
  const listed = JSON.parse((await sideAt(hostA, ['ls'], 'hosta')).stdout) as {
    hosts: { name: string; reach: string }[]; rejectedHosts: string[]; panes: { address: string; reach: string; state: string }[] };
  expect(listed.hosts.map((host) => [host.name, host.reach])).toEqual([['hosta', 'local'], ['hostb', 'up']]);
  expect(listed.rejectedHosts).toEqual(['pub: baseUrl is not a tailnet or loopback http(s) URL']);
  expect(listed.panes.map((pane) => [pane.address, pane.reach])).toEqual([[`hostb:${bPane.address}`, 'up']]);
  let screen = '';
  for (let attempt = 0; attempt < 40 && !screen.includes('from-host-b'); attempt += 1) {
    screen = (await sideAt(hostA, ['read', `hostb:${bPane.address}`], 'hosta')).stdout;
    if (!screen.includes('from-host-b')) await Bun.sleep(100);
  }
  expect(screen).toMatch(/^from-host-b\s*$/m);
  const snapshot = await simCli(['pty', 'snapshot', `hostb:${bPane.address}`], {
    mode: 'spawn', injectTestFlag: false, allowPaths: [['pty', 'snapshot']], stateRoot: hostA,
    env: { ELANOUS_ELS_HOST: 'hosta' },
  });
  expect(snapshot.exitCode, snapshot.stderr).toBe(0);
  expect(snapshot.stdout).toMatch(/^from-host-b\s*$/m);
  // Host B dies: A still lists it, as down; reading it says ? with the reason.
  b.kill();
  await b.exited;
  const after = JSON.parse((await sideAt(hostA, ['ls'], 'hosta')).stdout) as { hosts: { name: string; reach: string }[]; panes: unknown[] };
  expect(after.hosts.map((host) => [host.name, host.reach])).toEqual([['hosta', 'local'], ['hostb', 'down']]);
  expect(after.panes).toEqual([]);
  const failed = await sideAt(hostA, ['read', `hostb:${bPane.address}`], 'hosta');
  expect(failed.exitCode).toBe(1);
  expect(failed.stderr).toContain('hostb ?');
  // Host B restarts on the same window and reattaches the holder. Reads did not change the pane's recorded activity.
  const bAgain = await serve(hostB, ['--http', `127.0.0.1:${port}`], { ELANOUS_ELS_HOST: 'hostb' });
  expect(bAgain.output()).toContain('listening on');
  const back = JSON.parse((await sideAt(hostA, ['ls'], 'hosta')).stdout) as { hosts: { name: string; reach: string }[]; panes: { address: string; state: string }[] };
  expect(back.hosts.map((host) => [host.name, host.reach])).toEqual([['hosta', 'local'], ['hostb', 'up']]);
  expect(back.panes.map((pane) => [pane.address, pane.state])).toEqual([[`hostb:${bPane.address}`, listed.panes[0]!.state]]);
  expect((await sideAt(hostA, ['read', `hostb:${bPane.address}`], 'hosta')).stdout).toContain('from-host-b');
}, 120_000);

/** Environment capability probe (ELS-PREGATE-PTY): can this host spawn an els pane process and read its screen? Some
 *  pregate hosts cannot (the read comes back empty / «els holder: connection lost») — the same failure the baseline
 *  «one owner» test shows there. Where the capability exists, the stage-5 test runs with its full assertions. */
async function panesRunHere(): Promise<boolean> {
  const state = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-probe-'));
  const stop = new AbortController();
  let text = '';
  const run = simCli(['side', 'serve'], {
    mode: 'spawn', allowPaths: [['side']], stateRoot: state, cwd: state, env: { NODE_ENV: 'development', HERDR_ENV: '' },
    signal: stop.signal, killSignal: 'SIGKILL', timeoutMs: SERVE_LIFETIME_MS, onStdout: (chunk) => { text += chunk; },
  });
  let exited = false;
  void run.then(() => { exited = true; });
  try {
    const deadline = Date.now() + SERVE_READY_MS;
    while (Date.now() < deadline && !text.includes('listening on') && !exited) await Bun.sleep(50);
    if (!text.includes('listening on')) return false;
    const made = await side(state, state, ['new', '--ws', 'PROBE', '--cwd', state, '--', 'sh', '-c', 'printf pane-probe-ok; exec cat']);
    if (made.exitCode !== 0) return false;
    const pane = (JSON.parse(made.stdout) as { pane: string }).pane;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if ((await side(state, state, ['read', pane])).stdout.includes('pane-probe-ok')) return true;
      await Bun.sleep(100);
    }
    return false;
  } catch { return false; }
  finally {
    stop.abort();
    await run.catch(() => undefined);
    await reapStateRootHolders(state);
    rmSync(state, { recursive: true, force: true });
  }
}
const PANES_RUN_HERE = await panesRunHere();
if (!PANES_RUN_HERE) console.warn('SKIP stage 5: host cannot run pane processes (pregate PTY) — FU ELS-PREGATE-PTY');

test.skipIf(!PANES_RUN_HERE)('stage 5: 원격 new · attach · close — host A opens, watches and closes a pane that lives on host B', async () => {
  const hostA = tempDir('els5-a-');
  const hostB = tempDir('els5-b-');
  const sideAt = (state: string, args: string[], host: string, env: Record<string, string> = {}) => simCli(['side', ...args], {
    mode: 'spawn', allowPaths: [['side']], stateRoot: state, cwd: state, env: { NODE_ENV: 'development', HERDR_ENV: '', ELANOUS_ELS_HOST: host, ...env },
  });
  // B's write doors open only to its do-allow list (written before serve boots: the policy is read once, at boot).
  mkdirSync(join(hostB, 'els'), { recursive: true });
  writeFileSync(join(hostB, 'els', 'do-allow.json'), JSON.stringify({ sources: ['127.0.0.1', '::1'] }));
  const port = await freePort();
  const b = await serve(hostB, ['--http', `127.0.0.1:${port}`], { ELANOUS_ELS_HOST: 'hostb' });
  expect(b.output()).toContain('listening on');
  const a = await serve(hostA, [], { ELANOUS_ELS_HOST: 'hosta' });
  expect(a.output()).toContain('listening on');
  mkdirSync(join(hostA, 'els'), { recursive: true });
  // `sh` is registered as a host name on purpose (a command word must never be taken as a host); `relayhost` sits
  // on a route kind this build has no transport for.
  writeFileSync(join(hostA, 'els', 'hosts.json'), JSON.stringify({ hosts: [{ name: 'hostb', baseUrl: `http://127.0.0.1:${port}` },
    { name: 'sh', baseUrl: 'http://127.0.0.1:9' }, { name: 'relayhost', baseUrl: 'http://127.0.0.1:9', route: 'relay' }] }));
  const plainLocal = await sideAt(hostA, ['new', '--ws', 'LOCAL', '--cwd', hostA, '--', 'sh', '-c', 'printf stayed-local; exec cat'], 'hosta');
  expect(plainLocal.exitCode, plainLocal.stderr).toBe(0);
  const localMade = JSON.parse(plainLocal.stdout) as { address: string; pane: string; host?: string };
  expect(localMade.host).toBe(undefined);
  expect(localMade.address.includes(':')).toBe(false);
  let localScreen = '';
  for (let attempt = 0; attempt < 50 && !localScreen.includes('stayed-local'); attempt += 1) {
    localScreen = (await sideAt(hostA, ['read', localMade.address], 'hosta')).stdout;
    if (!localScreen.includes('stayed-local')) await Bun.sleep(100);
  }
  expect(localScreen).toContain('stayed-local');
  const aOwner = await asOwner(hostA);   // a local close walks A's own door (#39143): the person's owner credential
  const localClosed = await sideAt(hostA, ['pane', 'close', localMade.pane], 'hosta', aOwner);
  expect(localClosed.exitCode, localClosed.stderr).toBe(0);
  const relayAttach = await sideAt(hostA, ['attach', 'relayhost/p1'], 'hosta');
  expect(relayAttach.exitCode).toBe(2);
  expect(relayAttach.stderr).toContain('els attach: relayhost route relay is not available in this build');
  const relayNew = await sideAt(hostA, ['new', '--host', 'relayhost', '--', 'sh'], 'hosta');
  expect(relayNew.exitCode).toBe(1);
  expect(relayNew.stderr).toContain('els new: relayhost route relay is not available in this build');
  // Remote new: `els new --host hostb --ws GATE -- …` — B's owner makes the pane; it shows in B's list and in A's
  // federated ls, and the answer already carries the federated address (`hostb:ws/tab/pane`).
  const unknownHost = await sideAt(hostA, ['new', '--host', 'nowhere', '--', 'sh'], 'hosta');
  expect(unknownHost.exitCode).toBe(2);
  expect(unknownHost.stderr).toContain('els new: host nowhere is not registered in els/hosts.json');
  const made = await sideAt(hostA, ['new', '--host', 'hostb', '--ws', 'GATE', '--cwd', hostB, '--', 'sh', '-c', 'printf remote-stage-5; exec cat'], 'hosta');
  expect(made.exitCode, made.stderr).toBe(0);
  const created = JSON.parse(made.stdout) as { pane: string; address: string; host: string };
  expect(created.host).toBe('hostb');
  expect(created.address.startsWith('hostb:')).toBe(true);
  const bListed = JSON.parse((await sideAt(hostB, ['ls'], 'hostb')).stdout) as { panes: { pane: string }[] };
  expect(bListed.panes.some((row) => row.pane === created.pane)).toBe(true);
  const aListed = JSON.parse((await sideAt(hostA, ['ls'], 'hosta')).stdout) as { panes: { address: string; reach: string }[] };
  expect(aListed.panes.map((row) => [row.address, row.reach])).toEqual([[created.address, 'up']]);
  // `els read hostb:ws/tab/pane` straight from the created answer.
  let read = '';
  for (let attempt = 0; attempt < 50 && !read.includes('remote-stage-5'); attempt += 1) {
    read = (await sideAt(hostA, ['read', created.address], 'hosta')).stdout;
    if (!read.includes('remote-stage-5')) await Bun.sleep(100);
  }
  expect(read).toContain('remote-stage-5');
  // Remote attach over the HTTP line-JSON stream: frames arrive, typed input echoes, detach is quiet and keeps the pane.
  const screens: string[] = [];
  let streamEnd: { code: number; reason: string } | undefined;
  const attached = attachRemote({ name: 'hostb', baseUrl: `http://127.0.0.1:${port}` }, created.pane, { cols: 40, rows: 12 }, {
    onFrame: (frame) => screens.push(frame.screen),
    onEnd: (code, reason) => { streamEnd = { code, reason }; },
  }, 'hosta/stage-5');
  let saw = '';
  for (let attempt = 0; attempt < 50 && !saw.includes('remote-stage-5'); attempt += 1) {
    saw = screens[screens.length - 1] ?? '';
    if (!saw.includes('remote-stage-5')) await Bun.sleep(100);
  }
  expect(saw).toContain('remote-stage-5');
  attached.input('echo attached-input\n');
  let echoed = '';
  for (let attempt = 0; attempt < 50 && !echoed.includes('attached-input'); attempt += 1) {
    echoed = screens[screens.length - 1] ?? '';
    if (!echoed.includes('attached-input')) await Bun.sleep(100);
  }
  expect(echoed).toContain('attached-input');
  attached.detach();
  await Bun.sleep(400);
  expect(streamEnd).toBe(undefined);   // a detach is quiet (the caller finishes); a closed window or an exit talks
  const afterDetach = JSON.parse((await sideAt(hostB, ['ls'], 'hostb')).stdout) as { panes: { pane: string }[] };
  expect(afterDetach.panes.some((row) => row.pane === created.pane)).toBe(true);   // the pane kept running on B
  // Remote close: `host/pane` — B's owner closes it; B's list is empty again.
  const closed = await sideAt(hostA, ['pane', 'close', `hostb/${created.pane}`], 'hosta');
  expect(closed.exitCode, closed.stderr).toBe(0);
  const bAfter = JSON.parse((await sideAt(hostB, ['ls'], 'hostb')).stdout) as { panes: unknown[] };
  expect(bAfter.panes).toEqual([]);
  // B's audit names every attempt (op new · attach · close) and never the typed bytes.
  const audit = readFileSync(join(hostB, 'els', 'do-audit.jsonl'), 'utf8').trim().split('\n');
  expect(audit.some((line) => line.includes('"op":"new"') && line.includes('"ws":"GATE"'))).toBe(true);
  expect(audit.some((line) => line.includes('"op":"attach"') && line.includes(created.pane) && line.includes('attached'))).toBe(true);
  expect(audit.some((line) => line.includes('"op":"close"') && line.includes(created.pane))).toBe(true);
  expect(audit.some((line) => line.includes('attached-input'))).toBe(false);
  // The federated address form attaches too (`els attach hostb:ws/tab/pane` sends B's own ws/tab/pane).
  const second = JSON.parse((await sideAt(hostA, ['new', '--host', 'hostb', '--ws', 'GATE', '--cwd', hostB, '--', 'sh', '-c', 'printf by-address; exec cat'], 'hosta')).stdout) as { address: string };
  const byAddress: string[] = [];
  const viaAddress = attachRemote({ name: 'hostb', baseUrl: `http://127.0.0.1:${port}` }, second.address.slice('hostb:'.length), { cols: 40, rows: 12 }, {
    onFrame: (frame) => byAddress.push(frame.screen), onEnd: () => {},
  }, 'hosta/stage-5');
  for (let attempt = 0; attempt < 50 && !(byAddress[byAddress.length - 1] ?? '').includes('by-address'); attempt += 1) await Bun.sleep(100);
  expect(byAddress[byAddress.length - 1] ?? '').toContain('by-address');
  viaAddress.detach();
  expect((await sideAt(hostA, ['pane', 'close', second.address], 'hosta')).exitCode).toBe(0);
}, 120_000);

test('serve --http refuses a public bind address', async () => {
  const state = tempDir('els-pub-');
  const refused = await serve(state, ['--http', '0.0.0.0:8790']);
  expect(await refused.exited).toBe(2);
  expect(refused.output()).toContain('not a loopback or tailnet');
});

test('herdr words and defaults: workspace create with no options, pane run/send-keys/list/close, send presses Enter, options after -- are explained', async () => {
  const state = tempDir('els-parity-');
  const folder = join(realpathSync(tempDir('els-proj-')), 'myproj');   // the process cwd is the real path (/private/var on macOS)
  mkdirSync(folder);
  const server = await serve(state);
  expect(server.output()).toContain('listening on');
  const shell = { SHELL: '/bin/sh' };
  const owner = await asOwner(state);
  const asPerson = (args: string[], env: Record<string, string> = {}) => side(state, folder, args, { ...owner, ...env });
  // The person's yes, as the view sends it (attach-app: `confirmed: true`) with the owner token — the CLI has no such flag.
  const closeConfirmed = async (pane: string) => {
    const before = process.env.ELANOUS_ELS_OWNER_TOKEN;
    process.env.ELANOUS_ELS_OWNER_TOKEN = owner.ELANOUS_ELS_OWNER_TOKEN;
    try { return await requestEls(elsSocketPath(state), { op: 'close', pane, confirmed: true }); }
    finally { if (before === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN; else process.env.ELANOUS_ELS_OWNER_TOKEN = before; }
  };

  const created = await asPerson(['workspace', 'create'], shell);
  expect(created.exitCode, created.stderr).toBe(0);
  const pane = (JSON.parse(created.stdout) as { result: { pane: { pane_id: string }; root_pane: { cwd: string } } }).result;
  expect(pane.root_pane.cwd).toBe(folder);
  const paneId = pane.pane.pane_id;
  const workspaces = JSON.parse((await asPerson(['workspace', 'list'])).stdout) as { result: { workspaces: { name: string }[] } };
  expect(workspaces.result.workspaces.map((row) => row.name)).toEqual(['myproj']);

  const readUntil = async (needle: RegExp): Promise<string> => {
    let screen = '';
    for (let attempt = 0; attempt < 50 && !needle.test(screen); attempt += 1) {
      screen = (await asPerson(['pane', 'read', paneId])).stdout;
      if (!needle.test(screen)) await Bun.sleep(100);
    }
    return screen;
  };
  expect((await asPerson(['pane', 'run', paneId, 'echo run-ok'])).exitCode).toBe(0);
  expect(await readUntil(/^run-ok$/m)).toMatch(/^run-ok$/m);
  expect((await asPerson(['send', paneId, 'echo enter-ok'])).exitCode).toBe(0);   // Enter by default
  expect(await readUntil(/^enter-ok$/m)).toMatch(/^enter-ok$/m);
  expect((await asPerson(['pane', 'send-text', paneId, 'echo held'])).exitCode).toBe(0);   // no Enter
  await Bun.sleep(300);
  expect((await asPerson(['pane', 'read', paneId])).stdout).not.toMatch(/^held$/m);
  expect((await asPerson(['pane', 'send-keys', paneId, 'enter'])).exitCode).toBe(0);
  expect(await readUntil(/^held$/m)).toMatch(/^held$/m);
  const badKey = await asPerson(['pane', 'send-keys', paneId, 'ctrl+c', 'bogus']);
  expect(badKey.exitCode).toBe(2);
  expect(badKey.stderr).toContain('unknown key ctrl+c'); // #90792 P0 ② — ctrl+c is refused before any byte exists
  expect(badKey.stderr).toContain('nothing was sent');

  const misplaced = await asPerson(['new', '--', 'sh', '--cwd', folder]);
  expect(misplaced.exitCode).toBe(2);
  expect(misplaced.stderr).toContain('must come before --');
  const raw = await asPerson(['new', '--ws', 'R', '--cwd', folder, '--raw', '--', 'sh', '--cwd', folder]);   // a command that really takes --cwd runs
  expect(raw.exitCode, raw.stderr).toBe(0);
  const rawPane = (JSON.parse(raw.stdout) as { pane: string }).pane;
  expect((await closeConfirmed(rawPane)).exitCode).toBe(0);

  const listed = JSON.parse((await asPerson(['pane', 'list'])).stdout) as { result: { panes: { pane_id: string; cwd: string }[] } };
  expect(listed.result.panes.map((row) => [row.pane_id, row.cwd])).toEqual([[paneId, folder]]);
  // #39763 (ELS-ELN-SECURITY-RELAX, 11-23): the same-uid server socket treats a caller outside any pane
  // (outsider/owner — server-auth.ts authorizeRequest) as the operator: every op is allowed and still
  // audited, so the CLI's `pane close` (which carries no confirmation) closes the pane.
  const closed = await asPerson(['pane', 'close', paneId]);
  expect(closed.exitCode, closed.stderr).toBe(0);
  expect((JSON.parse((await asPerson(['pane', 'list'])).stdout) as { result: { panes: unknown[] } }).result.panes).toEqual([]);
}, 120_000);

test('bare `els` on an empty isolated state dir starts the server by itself (no launchd), shows the spaces, and a second run reuses it', async () => {
  const state = tempDir('els-bare-');
  const folder = tempDir('els-bare-cwd-');
  let pid = 0;
  try {
    const first = await side(state, folder, [], { SHELL: '/bin/sh' });
    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stdout).toContain('no panes yet');
    expect(existsSync(join(state, 'els', 'els.sock'))).toBe(true);
    expect(existsSync(join(state, 'els', 'events.jsonl'))).toBe(true);             // «serve-direct» recorded
    const ping = await requestEls(join(state, 'els', 'els.sock'), { op: 'ping' });
    pid = Number(/pid (\d+)/.exec(ping.message)?.[1]);
    expect(Number.isNaN(pid)).toBe(false);   // the ping answered with a pid
    expect(pid).not.toBe(0);
    expect((await side(state, folder, ['new', '--ws', 'W', '--cwd', folder, '--', 'sh'])).exitCode).toBe(0);
    const second = await side(state, folder, []);
    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stdout).toMatch(/working|idle/);
    expect(second.stderr).not.toContain('감독자');
    const status = await side(state, folder, ['supervisor', 'status']);
    expect(status.stdout).toContain('isolated state (never uses launchd)');
    expect(status.stdout).toContain('server answering');
  } finally {
    if (pid > 0) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
  }
}, 120_000);

test('`els workspace move` / `els tab move` change the order every list shows, and a restarted server keeps it', async () => {
  const state = tempDir('els-order-');
  const cwd = tempDir('els-order-cwd-');
  const first = await serve(state);
  expect(first.output()).toContain('listening on');
  let owner = await asOwner(state);
  const asPerson = (args: string[]) => side(state, cwd, args, owner);
  for (const ws of ['alpha', 'beta', 'gamma']) expect((await asPerson(['new', '--ws', ws, '--cwd', cwd, '--', 'sh'])).exitCode).toBe(0);
  const names = async () => (JSON.parse((await asPerson(['workspace', 'list'])).stdout) as { result: { workspaces: { name: string }[] } }).result.workspaces.map((ws) => ws.name);
  expect(await names()).toEqual(['alpha', 'beta', 'gamma']);
  expect((await asPerson(['workspace', 'move', 'gamma', '--before', 'alpha'])).exitCode).toBe(0);
  expect((await asPerson(['workspace', 'move', 'beta'])).exitCode).toBe(0);
  expect(await names()).toEqual(['gamma', 'alpha', 'beta']);
  const bad = await asPerson(['workspace', 'move', 'nope']);
  expect([bad.exitCode, bad.stderr]).toEqual([1, expect.stringContaining('unknown workspace')]);
  const tabs = (JSON.parse((await asPerson(['tab', 'list'])).stdout) as { result: { tabs: { tab_id: string }[] } }).result.tabs;
  const crossed = await asPerson(['tab', 'move', tabs[0]!.tab_id, '--before', tabs[1]!.tab_id]);
  expect([crossed.exitCode, crossed.stderr]).toEqual([2, expect.stringContaining('its own workspace')]);
  const moved = await asPerson(['tab', 'move', tabs[0]!.tab_id, '--workspace', 'alpha']);
  expect(moved.exitCode).toBe(0);
  const workspaces = (JSON.parse((await asPerson(['workspace', 'list'])).stdout) as { result: { workspaces: { name: string; workspace_id: string }[] } }).result.workspaces;
  const alphaId = workspaces.find(ws => ws.name === 'alpha')!.workspace_id;
  const alphaTabs = (JSON.parse((await asPerson(['tab', 'list', '--workspace', alphaId])).stdout) as { result: { tabs: { tab_id: string }[] } }).result.tabs;
  expect(alphaTabs.map(t => t.tab_id)).toContain(tabs[0]!.tab_id);
  expect((await asPerson(['tab', 'move', tabs[0]!.tab_id, '--workspace', 'alpha', '--before', tabs[1]!.tab_id])).exitCode).toBe(2);
  first.kill();
  await first.exited;
  const second = await serve(state);
  expect(second.output()).toContain('listening on');
  owner = await asOwner(state);   // the restarted server minted its own owner token
  expect(await names()).toEqual(['gamma', 'alpha', 'beta']);
}, 120_000);

test('both help screens — `els --help` and `elanous side --help` — show the whole confirmed description, word for word, and no old tail', async () => {
  const state = tempDir('els-help-');
  const confirmed = 'Elanous Side (els) — workspaces, tabs and panes in one screen; the command is `els`. In a terminal, bare `els` opens the whole screen.';
  // commander wraps long descriptions at the terminal width: compare the words, not the line breaks.
  const words = (text: string): string => text.replace(/\s+/g, ' ');
  // The `els` shim is exactly `exec elanous side "$@"` (scripts/install.sh), so its `--help` IS `elanous side --help`; the
  // second form asks the root command for the same screen through its own help, which lists `side` with the same text.
  // terra must-fix (PR self-review): compare BOTH whole screens against independent
  // literals — a containment check on the description (side) or the 'Elanous Side (els)'
  // prefix (root) proves only a fragment, not the screen. The literals below are the real
  // output, captured by running the dev bin exactly the way the helpers run it (spawn,
  // --test state, NODE_ENV=development, COLUMNS) and pasted verbatim — they are not
  // assembled from implementation constants. The old negative check ('Alias of the els
  // bin' absent) is subsumed by the whole-screen equality below.
  const sideHelpScreen = `Usage: els [options] [command]

Elanous Side (els) — workspaces, tabs and panes in one screen; the command is
\`els\`. In a terminal, bare \`els\` opens the whole screen.

Options:
  --list                                                   print the panes as lines instead of opening the screen (also what a pipe gets)
  --side                                                   open with the side list shown (remembered for next time)
  --no-side                                                open with the side list hidden (remembered for next time)
  --on <computer>                                          open the els screen of another computer over ssh; comes back by itself when the connection was lost
  --skill                                                  print the usage guide for coding agents (markdown) and exit
  -h, --help                                               display help for command

Commands:
  where [options]                                          Show the screen layout of each attached els client
  line [options]                                           How far behind each attached els screen is: bytes waiting, terminal answer time, key to screen time
  ui                                                       Check side panel UI templates
  side                                                     Change the right panel of the attached els screen
  worktree [sub] [path]                                    Git worktrees: list panes per worktree, open one in a pane, or remove an empty one
  seat [options] [seat]                                    Open a seat tab, or register OP with \`els seat set OP\`
  baton                                                    Delegate or return the OP acting lease
  supervisor                                               The launchd user agent that keeps the els server running: on · off · status
  serve [options]                                          Run the els server: the one owner of the journal and the pane PTYs (run once, by a supervisor)
  mcp                                                      els as an MCP server
  acp                                                      els as an ACP agent
  project                                                  Onboard and inspect self-contained project spaces (1 coordinator + N hands)
  hook-state [options] [payload]                           Ingest Claude Code hook (stdin) or Codex CLI notify payload and emit structured state to els
  up                                                       Review and apply a workspace declaration after terminal confirmation
  ls [options]                                             List workspaces, tabs and panes as JSON: this host and the hosts in els/hosts.json (a host that does not answer is listed as down)
  status-board [options]                                   One table of seats: seat, state, reason, since, model (a space coordinator sees its own spaces; OP every space)
  update-seat [options] <seat>                              Move one seat to the current install in place (same pane, same session) at its next turn boundary
  update-all [options]                                     Catch up registered ELS hosts to desiredSha, migrate seat tabs at their turn boundary, and print one result row per tab
  update-hold [options] <action>                           Block seat/hand tab moves (els update-seat · els update-all) while a broken build is out — reason · until · owner ledger, auto-released at the deadline
  new [options] [command...]                               Open a pane: the server spawns a PTY and records ws/tab/pane + cwd in the journal. No command → $SHELL, no --cwd → this folder, no --ws → the folder name. Options go BEFORE --
  fanout [options] <command...>                             Open one tab per item in a workspace («<prefix>·<i>»), each running the command with {item} (shell-quoted) and {i}; --max K queues the rest until earlier tabs exit. Prints the run record (runId) for \`els gather\`
  gather [options] <runId>                                  Fold a fanout run into JSON per tab: item · status (queued/running/exited/failed) · exit code · duration · last N screen lines (or a per-item --file)
  channel                                                  Typed messages between agents in different tiles: ls · read · post · ack · wait · hold · resume · open (ws:<id> · run:<id> · pair:<a>+<b>)
  open <board> [version]                                   Open a board in a new pane: release-board
  loop                                                     Loop agents in els: open <agent> [--ws W] (its live view tab in its space · restored after a restart) · close <agent> · ls (the kind=loop rows)
  overlay                                                  Floating elements over the els screen: open <element> · close <element|id> · ls
  term [command...]                                        Open, type into, read, or close a popup terminal
  element                                                  Elements as popup · tile · tab: open <kind> [--as] · frame <kind|id> <frame> · workbench · host
  obsidian [options]                                       Read-only Obsidian viewer in this pane: note list + markdown (vault = config obsidian.vault) · j/k Enter ⌫ · n new note · q quit
  files [dir]                                              Read-only file browser in this pane: list + preview · j/k Enter ⌫ . / · Enter = $PAGER · q quit
  widget                                                   Read-only board widgets as tabs: add <name> [--ws W] · ls
  read <pane>                                              Read a pane: a local pane id, ws/tab/pane, or host:ws/tab/pane on a registered host
  peek [options] <pane>                                    Snapshot of a seat or pane: state, the last turns of the eln session it runs, the screen tail and recent mail (read-only)
  watch [options] <pane>                                   Live stream of a seat or pane: new screen lines with a time, ✉ mail lines, session messages (read-only; Ctrl-C ends)
  status [options] <pane>                                  What a pane is doing, from the PTY the server owns: working/idle/exited/unknown (+ why) · input empty · last output ago · running tool
  grep <pattern>                                           Search the last screen of every pane — this host, the registered hosts and the herdr rows — for a literal pattern (hits as JSON: address · line · text)
  dump [options]                                           Dump every pane (this host + els/hosts.json hosts): activity table (index.md · index.json) and each screen as .ans (colours) · .svg · .txt, one screens.html per space, under ~/.elanous/els/dumps/<YYYYMMDD-HHMMSS>/
  send [options] <pane> <text>                             Type text into a live pane and press Enter (--no-enter: text only)
  do [options] <pane> <text>                               Type a line into a pane (local, ws/tab/pane or host:ws/tab/pane): marked «⇢ from · text», queued while the pane's turn is running. A local pane walks the control door first (default deny).
  snapshot <pane>                                          Save a pane's screen as an svg artifact (classic capture engine): prints {path}
  record <pane>                                            Record a pane's PTY output: first call starts (prints {recordingId}), the next call for the pane (even after it was closed) stops and saves the asciicast: prints {path}
  input [options] <pane> <text>                            Submit a direct operator line through the owner control door
  workspace|ws                                             Workspaces: list · create · rename · close · move · coordinator
  rename <kind> <id> <name>                                Rename a tab by id or unique name
  tab                                                      Tabs (herdr words): list · close · move
  tile [options]                                           Show every pane of a workspace at once as a live grid (arrows/hjkl focus · Enter zoom · ctrl+b t back · ctrl+b q quit)
  attach [options] [pane]                                  Show a local pane or registered host:ws/tab/pane live (ctrl+b q detaches) · --tile shows a workspace as a live grid
  attach-stdio <pane> <cols> <rows> [base-url] [ws] [tab]  SSH bridge (ELS-SSH-ATTACH-ANYWHERE): carry the attach wire on stdio, so a pane of this host can be attached from anywhere
  pane                                                     Panes (herdr words): list · read · send-text · send-keys · run · close
  import                                                   Bring another layout into els

Agents: run \`els --skill\` for the usage guide (verbs, rules, what not to do).

`;
  const rootHelpScreen = `Usage: elanous [options] [command]

말 한 줄로 시작: elanous harness say "…" — 끝까지 간다 · 다 보인다 · 스스로를 만들었다

Options:
  -V, --version                                output the version number
  --config-dir <dir>                           Override the elanous config / daemon root directory (default ~/.elanous). Pass at any position — works at the global or subcommand level. Replaces the legacy ELANOUS_DAEMON_DIR env var.
  -r, --remote [name]                          원격 북마크로 붙는다. \`-r\` 만 쓰면 default 북마크(값을 받지 않는다), 이름을 대려면 \`--remote <name>\`. 처음 1회 \`elanous nexus connect <host> --default\`.
  --test                                       격리 테스트 인스턴스로 실행 — cwd 의 git 트리(worktree 포함)에서 \`<트리>/.elanous-test\` 를 루트로 잡고 state·config 두 축을 함께 격리한다. config 사본이 없으면 자동 물질화. \`--test=<dir>\` 로 루트 직접 지정 가능(값 문법은 \`=\` 형태 하나 — 모호함 없음). ELANOUS_STATE_DIR/--config-dir 을 손으로 줄 필요가 없다.
  --name <name>                                대시보드 TUI 의 PTY 행(tui:<pid>)에 별명을 달고 뜬다 — \`elanous pty list\` 에 보이고 \`pty snapshot <name>\` 으로 부른다. 뜬 뒤 바꾸려면 \`elanous pty rename <ref> <name>\`.
  --legacy                                     은퇴한 classic 선택 옵션 — 안내 후 Next TUI를 연다.
  --tui <mode>                                 루트 TUI 선택(next|classic). classic은 은퇴하여 안내 후 Next TUI를 연다.
  --provider <name>                            Next TUI 세션 한정 provider 선택(전역 config 불변)
  --model <id>                                 --provider와 함께 Next TUI 세션 모델 선택
  --help-all                                   시스템 명령을 제외한 모든 최상위 명령 표시
  -h, --help                                   display help for command

Commands:
  feature                                      기능 공개 상태 보기 / Inspect feature availability
  preview [options] <target>                   Isolated PR/branch-head TUI + PWA preview; publish the TUI-COMFORT friction table to a PR
  pty                                          PTY control — <ref> is an id, nickname, or unique prefix (see 'pty list')
  pane                                         Pane compatibility entry via els
  design                                       Draw on the Elanous Design board from a conversation, here or on another computer (--on)
  chat-copy                                    A locked copy of your own chats in your space, readable on your other devices while this computer is off (off until you turn it on)
  device                                       Small devices at home: screens, watch and glasses that see, ask or decide in your Elanous
  guests                                       Manage an evening with guests
  side [options]                               Elanous Side (els) — workspaces, tabs and panes in one screen; the command is \`els\`. In a terminal, bare \`els\` opens the whole screen.
  input                                        Hand files or text to an eln tab's input line (never Enter): attach · paste · draft · state
  pr                                           PR landing commands
  repo                                         명시적 로컬 저장소 GitHub 비공개 발행
  role                                         관제부 Primary 임대 조회 및 수동 넘김
  machine                                      기계 식별자 · 맡은 일 · 자리 후보 순위
  playbook                                     checked YAML test playbooks
  image                                        하니스 이미지 원장 — 신분 표지(역할·보존·출신) · 원장 없는 레지스트리 태그 = transient
  home                                         Local home devices
  agent-env                                    에이전트 CLI 환경의 비밀 없는 프로필
  where [options]                              지금 이 프로세스가 어느 인스턴스(prod/test)에 속하는지와 그 이유를 보여준다 (READ-ONLY)
  bench                                        벤치 팔(같은 골 · 모델만 다른 발사) 원장 — harness ask/say --bench 가 쓴다
  rtcu                                         Realtime computer use (screen hand and supervisor KPIs)
  live-eyes [options]                          Show today’s live talks and their costs
  shadow                                       git 아닌 폴더의 이력을 인스턴스 밖 그림자 저장소에 남긴다
  llm [options] [text...]                      Ask a model without Elanous context, tools, or a session; use \`detect\` to inspect providers
  orchestrate                                  Goal-driven orchestration: plan a goal into an orchestration/v1 spec, run it across eln/codex/claude workers in els tiles
  api                                          앱 API 로컬·시뮬 시험 도구
  storage                                      저장소 공급자
  leader                                       은퇴한 리더 트리 명령
  pod                                          Pod 명령 Job — 하니스 없이 명령 하나를 돌리고 산출을 돌려받는다
  runs                                         실행 지문 조회
  browser [options]                            Drive the desktop browser, manage profiles and annotate pages.
  questions                                    AskUserQuestion 대기를 조회하고 파일 답을 기록한다
  usage [options]                              계정마다 행으로 「지금 쓸 수 있는 것이 얼마나 남았나」를 본다 (크레딧 축 ≠ 구독 축)
  live                                         Live 상세 관측 스위치
  research [options] [query...]                여러 웹 검색 엔진으로 조사 (사용 가능한 provider 를 병렬 검색)
  rfc                                          RFC registry (list/show initialize the database when absent)
  release                                      공개 배포 한 판 — prepare(로컬) → publish(--yes) → verify (docs/manual/MANUAL-versioning-and-release-2026-09-25.md)
  know [options] <words...>                    대표 지시 · 결정 · 판 칸 · 교훈을 한 질문으로 검색
  life                                         생애 종류 · 종류별 끝의 증거 · 반복 실행 시리즈
  notify [options] [text...]                   대표에게 운영 보고를 발송한다 (기본 kind: op-report)
  away                                         외출 모드 — 켜면 발행 현황을 텔레그램으로 따라간다(노드 전이 · 막힘 즉시 · 60분 생존 줄)
  freeze                                       착지 동결 상태 on/off/status
  herdr                                        herdr 연동 — herdr pane 의 elanous TUI 를 밖에서 다룬다
  flow                                         Wish 카드 → 칸 → 릴리스 판
  hq                                           본부 임대 — 하트비트·중재·단일 작성자 래퍼
  seat                                         분배된 자리의 하루 루프와 보고
  model-watch [options]                        제공자 문서에서 카탈로그 변경 제안을 만든다; 자동 적용하지 않는다
  bootstrap                                    Install safe first-run tools and add elanous to PATH
  doctor [options]                             Reports whether credentials resolve and where each resolution comes from
  control                                      독립 관제부
  resources                                    관제부 자원 조회
  train                                        열차 관측
  hooks                                        외부 웹훅 수신·재전송
  setup [options]                              Check OpenAI Codex setup and guide each missing credential step
  member                                       Manage member credentials and approved app-session handoffs.
  members                                      Platform-admin commands for member and enterprise spaces.
  start [options]                              Discover LLM, ensure Nexus is healthy, and open the GUI or TUI
  grounding                                    그라운딩 출처 레지스트리
  graph                                        Run a declared command graph or inspect its latest run
  loop                                         Inspect and control graph-backed loop agents
  def                                          Inspect supported YAML definitions
  land                                         Land graph — judge → land under judge-kingdom autonomy (shadow by default)
  land-graph [options]                         Run one landing graph tick
  win
  resource                                     자리별 루프 자원 관측 · 매시 자원 최적화 표(RESOURCE-OPT-HOURLY)
  card                                         Inspect task cards
  launch-head                                  발사 앞 머리 — 골이 Pod 로 가도 되는지 판정
  a2a                                          A2A 에이전트 서버와 공개 카드
  plugin                                       Install and manage Elanous plugins
  make [options] <request>                     Classify a one-line request and make a plugin or build a workflow
  skills                                       Check, install and repair skills
  connect [options] <agent>                    Use the skills you already have in another agent (claude | codex) or a Claude Code plugin folder — registers in place, never copies; plugin MCP servers are added switched off
  import [options]                             Show what elanous can bring over from Claude Code, Codex, ~/.agents, OpenClaw and Hermes — a plan first; \`--apply\` registers skills in place and adds MCP switched off, \`--undo\` puts everything back
  team                                         Validate a YAML team definition
  team-set                                     Install, remove and list persona team sets
  persona                                      Persona presets — AI coworkers you pick and customise (list · add · edit · show)
  market                                       Signed plugin marketplace
  steward                                      Steward loop controls
  work                                         PULL work: claim your next READY cell
  pulse                                        OP structural pulse — phase · rhythm · gaps · burst (replaces the pinned standing goal)
  phase                                        OP phase ledger — one desired row (CEO «가속» · 숫자) every supervisor converges on · observed ⊕ capacity · COS calibration (sim-world) → OP decision
  readiness                                    Resource readiness policy
  ops-value                                    Operating values (hand ceilings · active pool · mix shares …) — the ledger overlay on the YAML default · one audited write door, never a PR
  green                                        The graph that conducts the green cells: what it does now, how wide it may go, and stop
  capsule                                      Capsule workspace lifecycle
  fail                                         Submit and track failures owned by RECOVERY
  risk                                         Risk-phase protocol (COS) — when the speed drops: one precise snapshot · one report request to every sub-coordinator · one observe-only dry-run · one diagnosis card to OP
  recipe                                       Recipe book — signal → check → device → manual fix (graphs/recipes · read only)
  coach                                        Coach action ledger — what the coach did outside eln OP (rides the OP WORLD block)
  op                                           OP world model
  world                                        World registry — every actor (seats · loops · supervisors · launchd · cron · hosts · processes · fuel · credentials) on the lease ledger
  signal                                       Elan signals — post a need · status · result to the shared board; the owner comes from the world guide
  route                                        Route work to resources from the world registry (no fixed lists)
  brain                                        Brain door (수호자 두뇌 공급): which brain can think on which host now · one door for every consumer · failures feed it back
  ai [options]                                 Connect your AI: a row per provider — what this computer already has (no value read) · sign in once · or enter a key
  grant                                        Share your compute credit (e.g. a RunPod key) without handing anyone the key — COMPUTE-GRANT
  job                                          GATE-DESK (게이트 접수처) — submit a gate job and collect its receipt later: submit · status · collect · cancel (kinds: graphs/policies/job-kinds.yaml)
  cli                                          Inspect CLI spawn cost
  hand                                         Hand folders (kit hand-workspace · graphs/policies/hand-workspace.yaml): one root per host, <root>/<SEAT>/{work,tmp,logs,worktrees}
  policy                                       Policy packs (graphs/policies/*.yaml ⊕ live overlay) — llm-accounts: credits · caps · route order · levels · phases · overrides
  alloc                                        ALLOCATION-BUDGET — LLM·머신 할당(신원·목적·기간·실사용) ⊕ 예산 — 임대 장부 위
  hold                                         HOLD ledger — a HOLD is an object {id · owner · cells · reason · expiry · unlock}; unregistered HOLDs surface to OP after 30 min
  qa                                           Question ⊕ answer ledger (✋ · blocks · mail · judge · land — read-only view) and its retro
  pipeline                                     Pipeline checks (supply · implement · gate · review · land · rail · health)
  fed                                          Federation state ledger (fed-state) — state answers without mail
  world-phase                                  World phase fact (world.phase · graphs/policies/world-phase.yaml) — the rail gate reads it
  directive                                    Turn instructions into Linear issues
  connector                                    External task connectors
  storyboard                                   스토리보드 정본 검사 · MD 생성
  python                                       elanous 가 쓰는 파이썬(해석 · 점검 · elanous venv 셋업) — RFC-doctor-fix-build-toolchain-and-python-by-distro
  rail                                         rail stage ledger — every install · rollback · self-update · update-all as one request row (actor · why · host) and one result row
  desktop                                      The Elanous desktop app on this computer
  self-update|update [options]                 설치본은 릴리스로, 체크아웃은 깨끗한 체크아웃으로 갱신 · --auto 는 캐너리 자동 판단, --auto on|off|status 는 기존 자동 갱신 서비스 관리
  measure-fabric-arc-ab                        Fabric 분해 아크의 축소/전체 그라운딩 A/B를 관측하고 표와 JSON 결과를 낸다
  mcp                                          MCP (Model Context Protocol) server / client integration
  relay                                        Encrypted WebSocket relay
  telegram-test [options]                      Standalone TEST telegram bot (separate token) — full Q&A/HITL/delegate path with ISOLATED state, WITHOUT touching the production daemon. Restart THIS process to test code changes; the live daemon stays up.
  telegram                                     텔레그램 봇 — 넥서스 밖에서 도는 정식 Q&A 폴러
  discord-test [options]                       Standalone TEST discord session (SAME app/token, scoped to discord.testChannel.channelId) with ISOLATED state, WITHOUT touching the production daemon. Restart THIS process to test code changes; the live daemon stays up.
  sync [options]                               Sync skills to local or remote machines
  status                                       Show current sync status and detect changes since last sync
  git <args...>                                Run git through the git-fs gateway and append a pipe-visible exit status
  gh <args...>                                 Run gh with retry-safe reads and append a pipe-visible outcome
  theme                                        Inspect and configure dashboard themes
  history [options]                            Show sync history
  inspect [options]                            Inspect remote targets without syncing
  retro                                        Read-only retrospective facts from existing logs
  memory                                       Persistent memories injected into every chat turn (user / feedback / project / reference)
  memory-backfill [options]                    Retroactively backfill crown directives into seat memory, verify recall, and write MEMORY-BACKFILL.md
  decide [options] <question>                  Jev(System One)에게 «확률이 붙은» 판정 하나를 묻는다 — 기본 예/아니오. 📚 docs/manual/MANUAL-typesafe-jev-system-one-2026-09-20.md
  ax-screen [options] <tasks.json>             업무 목록을 Jev 로 스크리닝해 자동화 후보 순위를 낸다. 📚 docs/manual/MANUAL-ax-task-screening-2026-09-20.md
  decide-recipe [options] <name> <state.json>  이름 붙은 레시피로 판정한다. 질문은 recipes/<name>.json 에 «고정»되어 있다 — 매번 짓지 않는다.
  signals [options]                            신호 파이프라인 퍼널(READ-ONLY) — 유입→분류→critical→2차→확정→집행 각 단계 수·통과율·갭. 게이트 튜닝 판단 근거.
  loops [options]                              루프 에이전트 자산 원장(READ-ONLY) — 목표까지 반복하는 실행 주체(계약/자율/코디네이터)를 미션연관·독립·라이프사이클별로. 좀비(TTL 초과) 감지.
  buzz [options]                               커뮤니티 버즈 온디맨드 브리핑 — 수집분 조회 + stale(밤/주말)이면 실시간 그랩 폴백. 매매 아님(정성 신호).
  harness                                      dev-harness worktree 수명 — 워크트리 생성(worktree add)·조회(worktrees)·정리(clean)·프로세스 관찰(processes)
  context                                      외부 에이전트 맥락 이벤트
  coord                                        조율 채널 맥락 원장
  incident                                     Codified P0/P1 emergency incident mode (open · assign · report · close · status)
  case                                         Case ledger verbs (incident resolve)
  self                                         Self-awareness memory — 외부 도구(Claude Code/Codex)가 구현/변경 이력을 elanous 기억에 주입·회상
  factcheck [options] <query...>               팩트체크 — 내부(발송 리포트/대화) 먼저 검색 → 없으면 외부(X/레딧/웹) 에스컬레이션
  provider|providers                           Show the currently active LLM provider + model + auth status
  provider:set [options] <name>                Swap active LLM provider in config.json (auto-backs-up the previous config to its \`.bak\` sibling — ⛔ the path is the ACTIVE config, not a fixed one: run \`elanous where\` to see it). Useful for A/B testing model behaviour — e.g. \`elanous provider:set anthropic\` to force-switch to Claude, then \`elanous provider:set restore\` (or \`elanous provider:restore\`) to roll back.
  provider:restore                             Restore config.json from the automatic backup written by \`elanous provider:set\`.
  provider:rotate [options] [sub] [target]     Cycle through the rotation list. With no argument: advance one step. Sub-commands: \`list\` (print list), \`reset\` (jump to first entry), \`add <provider> [-m model] [-l label]\` (append), \`remove <label>\`, \`clear\` (wipe rotation).
  provider:use <needle>                        Jump to a specific rotation entry by label / provider name / model substring. Auto-backs-up config.json before the switch (restore with \`elanous provider:restore\`). Example: \`elanous provider:use opus\`, \`elanous provider:use grok\`, \`elanous provider:use gpt-5\`.
  status-bar [options]                         Print the status pills (working dir + git + model) — pipe into shell prompt or preview
  schedule                                     스케줄/크론 CRUD (registry·crontab·기억 정합). --json 으로 프로그래매틱 소비.
  guardian                                     크론 수호자 그림자 관측(기존 크론·알림 무변경)
  review <pr> [extra...]                       Review a PR on the reviewer graphs/policies/review-mix.yaml picks (terra | claude-acp by PR number · the other half when one is blocked · grok when both are and <70% · never GLM), then the guardian's route for that engine. Prints every skip/refusal reason. Extra args go to \`self review\`.
  res                                          RES 왕국 — 정책(단일 원본) · 수호자 순찰 · 그림자 비교 · 판단 캡슐
  watch                                        Save watch promises and monitor watcher heartbeats
  intake                                       바깥 사실·문서를 elanous 현재와 대조하거나 태스크로 받는다
  stage                                        Run or check a presenter talk
  logs [options]                               전 서피스 로그 조회/실시간 tail (adb logcat 동형) — level/surface/category/grep 필터
  turn                                         턴 생애 관측 — 조회 전용
  credentials                                  Encrypted host credential backup and restore preflight.
  cred                                         Inventory credential metadata without displaying credential values.
  secret                                       Store and manage API keys without displaying their values.
  sim                                          격리 시나리오를 실행하고 화면·로그 기대값을 대조한다
  ad [options] [input...]                      판매 URL, 텍스트 브리프 또는 실사 이미지로 광고 제작 파이프라인을 시작
  docs                                         문서 지식 검색/관리 — knowledge.db 벡터+BM25 하이브리드 (DocOps)
  decisions                                    대표 결정 로컬 원장
  claims                                       소구점 실측 근거 로컬 원장
  lesson                                       교훈 · 재발 로컬 원장
  directives                                   사람 발화 로컬 색인·검색·내보내기
  fleet                                        멀티 elanous 인스턴스 통합 뷰(READ-ONLY 연합) — 등록 인스턴스·보유 스토어 매트릭스. \`logs instances\` 일반화(kubectl get nodes 등가). 연합 조회는 \`session list --all-instances\` 등.
  receipt                                      Receipt ledger (land-graph/receipts.jsonl) — one write door per receipt row
  goal                                         Goal contract verification and proof ledger commands
  copilot                                      Copilot goal conductor — one goal → done-when with receipts, any mix of bodies (Elanous · codex · claude · agy)
  ops                                          운영 관측·수복 — 미션·태스크·계약 루프·오케스트레이터 상태와 카드 기반 heal. --json 프로그래매틱.
  catalog                                      서명된 LLM 모델 카탈로그 관리
  host                                         호스트 읽기 문(host@1) — 물리·VM·스팟·Pod 한 줄 모양 · 원장 하나(수호자 기록) · 읽기 전용
  hosts                                        원격 호스트 설치본(installedSha) 원장
  auth                                         Sign in through the Elanous browser
  body                                         Subscription bodies on hosts (agy · claude · grok) — sign-in door
  org                                          Declarative organization: seats · roles · spaces · duties (federation.yaml org:)
  rnr                                          R&R map (책임 지도) — A·R·D·C·I per domain, from graphs/policies/liaison-map.yaml rnr
  federation                                   federation.yaml — the one declaration of hosts · spaces · seats · loops · services: export · up · lint
  bus                                          OP context bus — one typed append-only stream Claude OP and eln OP both read and write (ceo-request · decision · commitment · status · handoff · opinion · consult)
  proxy                                        CEO proxy principal (CLAUDE-OP): grant once from your own terminal · status · revoke
  app                                          Validate, build and share local apps
  outputs                                      산출물 원장 조회 (읽기 전용)
  publish                                      external-markdown 게시 라이프사이클 — 만료 게시물 GC(S3 콜드 백업·삭제 아님)
  env                                          환경 감지
  agent-mission|codex                          Agent-mission CLI — 외부 에이전트 backend(codex[디폴트]·claude·agy·grok·aside·openclaw·hermes) 미션·리뷰 워치·셋업. \`codex\` 는 deprecated alias(하위호환).
  dev|drive [options] [text...]                ⛔ \`drive\` 별칭으로 부르면 옵션은 아홉뿐 (--goal · --attach · --max-steps · --poll-ms · --model · --cwd · --worktree · --json · --jail-home) — \`--attach <ref>\` 는 이미 있는 PTY 를 몬다(생략하면 셸 명령을 새로 띄운다). 나머지는 전부 \`dev\` 전용이고 \`drive\` 에서는 거부된다. dev 와 drive 는 한 명령이라 이 도움말을 공유하므로, 아래 목록은 \`dev\` 기준이다. ⚠️ 실험 — 통합 self-dev 파이프라인 runDevPipeline. --backend self(디폴트·elanous-chat 자체구현)|codex/claude/agy/grok(외부). --transport pty(디폴트·worktree·--branch 필수)|acp(cwd 세션·U6·capability 미검증). 미배선 조합은 NotYetUnified 명시 거부. ★self 는 무인 완결이 기본(PR 개설→auto-review 라벨→리뷰 clean 시 병합) — 끄려면 --no-open-pr/--no-auto-review/--no-auto-merge. 관측=elanous logs --category dev-pipeline · 상세=docs/manual/MANUAL-frontdoor-selfdev-dogfood-mechanism-2026-07-25.md
  keys [options] [context]                     Print all keybindings + slash commands. Optional context filter.
  finance                                      Native finance/investment logic (SSOT) — skill thin-client 진입점
  config                                       Inspect and edit ~/.config/elanous/config.json
  mission [options]                            Run a stateless agent mission and exchange replies by missionId
  tasks|task                                   TOX 태스크 조회 및 승인 · TASK-AGENT 과제 넘기기(hand)
  brief                                        대표 브리핑 항목 원장과 슬롯 발송
  burst-board [options]                        Burst Board — calm ↔ burst resource board (live · --replay demo · prewarm)
  workers-board [options]                      Agents/Workers Board — every worker: body · progress · asks pending (read-only)
  demo                                         Demo scenes
  labels                                       PR 라벨 등록표 조회·GitHub 동기화
  msg                                          Durable seat-addressed messages
  room                                         Rooms — chat with members of your space and invited agents (@codex · @claude · elan/seat/hand)
  artifacts                                    Artifacts — everything your Elans and agents produced (the Work shelf)
  organs                                       Organs — Elan teams at work (the Work board)
  autopilot                                    Session autopilot (seat goal)
  announce                                     Federation announces — how far each seat took one in (uptake levels)
  chaos                                        Chaos army — inject org/trigger/host faults and measure who heals and how fast (CHAOS-ARMY-HARNESS)
  immune                                       Immune system observations and HITL bundle handling
  commitment                                   Commitment ledger (beta) — list commitments and close them done or blocked with evidence
  statusline                                   Check and preview your status-line definition (statusline.yaml)
  shell-init <shell>                           Print optional shell integration for command-line suggestions
  q [options] <request...>                     Print one shell command for a natural-language request; never runs it
  ask [options] <text...>                      Ask one question with Elanous context, then print the reply
  do [options] <text...>                       Investigate a task and execute it in this terminal (the execution mode); destructive commands require y/N.
  onboarding [options] [step] [service]        Run the first-run wizard. Pass a step name (llm|skills|obsidian|telegram|discord|voice-ai) to run only that step. \`sign-in [chatgpt|claude|google|grok|glm|openrouter]\` signs in with what you already have and makes it the brain.
  login                                        Authenticate to an LLM provider via OAuth
  session                                      Manage conversation sessions
  chat [options] [text...]                     Send one message in a new session (or a continued one with --continue/--resume/--session) and print the reply
  repl [options]                               Sticky multi-turn REPL — same session across turns, no per-turn process boot. Drives chat / agent / scenario from one shell. Boots a new session by default; --continue/--resume continue the active one, --session <id> resumes an explicit one, --scenario <yaml> for a scripted run, JSONL on stdin for piped automation.
  agent [options] [text...]                    Single-turn agent — same as \`chat\` but with the tool loop on by default (Read/Grep/Glob/ListDir/Edit/Write + Bash). Use this when the LLM needs to inspect files / run commands / debug itself.
  registry                                     모델 카탈로그(catalog/=SSoT) 관측 — 라우팅 맵 drift 감사
  tier                                         LLM tier→모델 SSOT 조회 — provider별 budget/balanced/better/best/loaded 사다리(llm-tier-map). "grok low" 같은 별칭 흡수.
  elan                                         Elans — task agents with their own body: wake on a goal, grow organs as needed, finish by done-when, clean up, remember, sleep
  local                                        Local OpenAI-compatible LLM — ping, list, test, setup
  scheduler|sched [args...]                    Retired — scheduling is now a workflow-runtime Schedule Trigger node (\`elanous wf\`)
  attach [options]                             ACP client for the running elanous daemon. Three modes: handshake-only (default), one-shot (--message), interactive REPL (--interactive). Local (unix socket) or remote (--host / --url) over Tailscale.
  wf|workflows                                 Run YAML DAG workflows (workflow-runtime · prompt|bash|skill|cft|approval|if|switch|iteration|classify|extract|set|filter|template|http|showroom|task|scheduleTrigger|webhookTrigger|discordTrigger|telegramTrigger|manualTrigger|chatTrigger|subworkflow|knowledge nodes). Aliases: \`workflows\` (plural) · \`workflow\` (singular).
  nexus                                        NEXUS — unified TUI shell + supervisor + meta-api (Phase N-1, opt-in)
  phone                                        Connect the phone app to this computer
  notices                                      Inspect notification delivery and answer history
  token                                        Manage the ACP admin token
  acp                                          Agent Client Protocol — spawn ACP agents (claude-code, codex, gemini)
  voice                                        Voice tier + identity helpers (STT slider · TTS voice id · cost preview)
  help [command]                               display help for command

ACP server (Agent Client Protocol)
  Usage: elanous --acp-server [--transport=stdio|unix-socket|websocket] [options]
  Example: elanous --acp-server --transport=websocket

  --transport=stdio|unix-socket|websocket  Connection transport (default: stdio)
  --socket-path=<path>                    Unix socket path (unix-socket only)
  --port=<number>                         Listening port (websocket only)
  --host=<host>                           Bind host (websocket only)
  --tool-cwd=<path>                       Default working directory for tools
  --no-auth                               Disable websocket token authentication

  Zed setup and connection check: docs/manual/MANUAL-zed-acp.md

`;
  expect(words(sideHelpScreen)).toContain(confirmed);
  expect(words(rootHelpScreen)).toContain(confirmed);
  const viaSide = await side(state, state, ['--help'], { COLUMNS: '300' });
  expect(viaSide.exitCode).toBe(0);
  expect(words(viaSide.stdout)).toBe(words(sideHelpScreen));
  const viaRoot = await simCli(['--help'], { mode: 'spawn', allowPaths: [[]], stateRoot: state, cwd: state, env: { NODE_ENV: 'development', COLUMNS: '300' } });
  expect(viaRoot.exitCode).toBe(0);
  expect(words(viaRoot.stdout)).toBe(words(rootHelpScreen));
}, 120_000);

test('els send submits a long bracketed paste through a real owned PTY and observes the turn', async () => {
  const state = tempDir('els-send-verified-');
  const server = await serve(state);
  expect(server.output()).toContain('listening on');
  const captured = join(state, 'captured.txt');
  const script = 'import os,sys,tty; tty.setraw(0); os.write(1,b"\\x1b[?2004hREADY\\r\\n"); b=b""\nwhile not b.endswith(b"\\x1b[201~\\r"):\n c=os.read(0,8192)\n if not c: break\n b+=c\nopen(sys.argv[1],"wb").write(b); os.write(1,b"\\r\\nWorking (esc to interrupt)\\r\\n"); import time; time.sleep(5)';
  const created = await side(state, state, ['new', '--ws', 'HQ', '--cwd', state, '--', 'python3', '-u', '-c', script, captured]);
  expect(created.exitCode).toBe(0);
  const pane = (JSON.parse(created.stdout) as { pane: string }).pane;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !(await side(state, state, ['read', pane])).stdout.includes('READY')) await Bun.sleep(50);
  const text = `${'한글'.repeat(4000)}\nsecond line`;
  const sent = await side(state, state, ['send', pane, text], await asOwner(state));
  expect(sent.exitCode, sent.stderr).toBe(0);
  expect(sent.stdout).toContain('turn started');
  expect(readFileSync(captured, 'utf8')).toBe(`\x1b[200~${text}\x1b[201~\r`);
}, 30000);

test('the real long-paste CLI scenario runs when the runner omits SHELL', async () => {
  const env = { ...process.env };
  delete env.SHELL;
  const child = Bun.spawn([process.execPath, 'test', import.meta.path, '--test-name-pattern', '^els send submits a long bracketed paste'], {
    env, stdout: 'pipe', stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(exitCode, stdout + stderr).toBe(0);
  expect(stdout + stderr).toContain('1 pass');
  expect(stdout + stderr).toContain('0 fail');
}, 120_000);

test('workspace rename changes only the named workspace (the relaxed same-uid door needs no owner token)', async () => {
  const state = tempDir('els-ws-rename-');
  const server = await serve(state);
  expect(server.output()).toContain('listening on');
  for (const ws of ['Alpha', 'Beta']) {
    const created = await side(state, state, ['new', '--ws', ws, '--', 'sh']);
    expect(created.exitCode, created.stderr).toBe(0);
  }
  const list = async () => JSON.parse((await side(state, state, ['ws', 'list'])).stdout) as { result: { workspaces: { workspace_id: string; name: string }[] } };
  // #39763 (ELS-ELN-SECURITY-RELAX, 11-23): a token-less same-uid caller (outsider) is the operator, so the
  // CLI's `ws rename` renames without an owner token; only the named workspace changes.
  const renamed = await side(state, state, ['ws', 'rename', 'Alpha', 'Changed']);
  expect(renamed.exitCode, renamed.stderr).toBe(0);
  expect((await list()).result.workspaces.map((row) => row.name)).toEqual(['Changed', 'Beta']);
  const owner = await asOwner(state);
  // Value errors stay errors for the owner too: an unknown workspace or a blank name renames nothing.
  expect((await side(state, state, ['workspace', 'rename', 'missing', 'No'], owner)).exitCode).not.toBe(0);
  expect((await side(state, state, ['ws', 'rename', 'Changed', '   '], owner)).exitCode).not.toBe(0);
  const after = await list();
  expect(JSON.stringify(after)).toContain('Changed');
  expect(JSON.stringify(after)).toContain('Beta');
  expect(JSON.stringify(after)).not.toContain('Alpha');
}, 120_000);

test('tab close removes only the named tab and preserves its workspace', async () => {
  const state = tempDir('els-tab-close-');
  const server = await serve(state);
  expect(server.output()).toContain('listening on');
  for (const title of ['one', 'two']) {
    const created = await side(state, state, ['new', '--ws', 'W', '--title', title, '--', 'sh']);
    expect(created.exitCode, created.stderr).toBe(0);
  }
  const tabs = JSON.parse((await side(state, state, ['tab', 'list'])).stdout) as { result: { tabs: { tab_id: string; label: string }[] } };
  expect(tabs.result.tabs.map(t => t.label)).toEqual(['one', 'two']);
  const owner = await asOwner(state);
  const unconfirmed = await side(state, state, ['tab', 'close', tabs.result.tabs[0]!.tab_id], owner);
  expect(unconfirmed.exitCode).toBe(2);
  expect(unconfirmed.stderr).toContain('confirmation unavailable');
  const closed = await (async () => {
    const previous = process.env.ELANOUS_ELS_OWNER_TOKEN;
    try {
      process.env.ELANOUS_ELS_OWNER_TOKEN = owner.ELANOUS_ELS_OWNER_TOKEN;
      return await requestEls(elsSocketPath(state), { op: 'close-tab', tab: tabs.result.tabs[0]!.tab_id, confirmed: true });
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
      else process.env.ELANOUS_ELS_OWNER_TOKEN = previous;
    }
  })();
  expect(closed.exitCode, closed.message).toBe(0);
  const remaining = JSON.parse((await side(state, state, ['tab', 'list'])).stdout) as { result: { tabs: { label: string }[] } };
  expect(remaining.result.tabs.map(t => t.label)).toEqual(['two']);
  expect((await side(state, state, ['tab', 'close', 'missing'], owner)).exitCode).toBe(2);
}, 120_000);

test('els rename tab resolves a unique name and stable id through the owner door', async () => {
  const state = tempDir('els-tab-rename-');
  await serve(state);
  for (const title of ['one', 'two']) expect((await side(state, state, ['new', '--ws', 'W', '--title', title, '--', 'sh'])).exitCode).toBe(0);
  const owner = await asOwner(state);
  expect((await side(state, state, ['rename', 'tab', 'one', 'first'], owner)).exitCode).toBe(0);
  const list = async () => JSON.parse((await side(state, state, ['tab', 'list'])).stdout) as { result: { tabs: { tab_id: string; label: string }[] } };
  const before = await list();
  expect(before.result.tabs.map(t => t.label)).toEqual(['first', 'two']);
  expect((await side(state, state, ['rename', 'tab', before.result.tabs[1]!.tab_id, 'second'], owner)).exitCode).toBe(0);
  expect((await list()).result.tabs.map(t => t.label)).toEqual(['first', 'second']);
}, 120_000);

test('status-board always displays M7 weekly judge-load comparison (empty, injected PASS, and corrupt read failure)', async () => {
  const state = tempDir('els-m7-board-');
  const server = await serve(state);
  expect(server.output()).toContain('listening on');

  // 1) Empty state: unknown verdict, never fabricated as 0
  const emptyJsonRes = await side(state, state, ['status-board', '--json']);
  expect(emptyJsonRes.exitCode, emptyJsonRes.stderr).toBe(0);
  const emptyPayload = JSON.parse(emptyJsonRes.stdout) as { stalledHands: { counts: { total: number }; summaryLine: string }; judgeWeekly: { verdict: string; currentWeek: { judgeWaitMedianMin: number | null; holdCloseMedianHours: number | null; judgeRounds: number | null; landingsPerHour: number | null } } };
  expect(emptyPayload.stalledHands.counts.total).toBe(0);
  expect(emptyPayload.stalledHands.summaryLine).toBe('멈춘 손 0');
  expect(emptyPayload.judgeWeekly.verdict).toBe('unknown');
  expect(emptyPayload.judgeWeekly.currentWeek.judgeWaitMedianMin).toBeNull();
  expect(emptyPayload.judgeWeekly.currentWeek.holdCloseMedianHours).toBeNull();
  expect(emptyPayload.judgeWeekly.currentWeek.judgeRounds).toBeNull();
  expect(emptyPayload.judgeWeekly.currentWeek.landingsPerHour).toBeNull();

  const emptyTextRes = await side(state, state, ['status-board']);
  expect(emptyTextRes.exitCode, emptyTextRes.stderr).toBe(0);
  expect(emptyTextRes.stdout).toContain('멈춘 손 0');
  expect(emptyTextRes.stdout).toContain('판정국 주간 효과(M7) [미확보]');

  // 2) Inject this-week and previous-week ledgers → PASS with weekly comparison deltas
  const now = Date.now();
  const hourMs = 3_600_000;
  const dayMs = 24 * hourMs;
  const minuteMs = 60_000;
  const writeJsonl = (rel: string, rows: unknown[]) => {
    const full = join(state, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  };
  writeJsonl('judge-events/events.jsonl', [
    { schemaVersion: 'judge-event/1', eventId: 'cur-req', eventType: 'request', requestId: 'r-cur', occurredAt: new Date(now - 2 * dayMs).toISOString(), producer: 'judge-butler', cellId: 'C1' },
    { schemaVersion: 'judge-event/1', eventId: 'cur-term', eventType: 'terminal', requestId: 'r-cur', roundId: 'rd1', attemptId: 'a1', occurredAt: new Date(now - 2 * dayMs + 20 * minuteMs).toISOString(), producer: 'judge-butler', cellId: 'C1', terminalState: 'completed', verdict: 'green' },
    { schemaVersion: 'judge-event/1', eventId: 'prev-req', eventType: 'request', requestId: 'r-prev', occurredAt: new Date(now - 9 * dayMs).toISOString(), producer: 'judge-butler', cellId: 'P1' },
    { schemaVersion: 'judge-event/1', eventId: 'prev-term', eventType: 'terminal', requestId: 'r-prev', roundId: 'rd1', attemptId: 'a1', occurredAt: new Date(now - 9 * dayMs + 50 * minuteMs).toISOString(), producer: 'judge-butler', cellId: 'P1', terminalState: 'completed', verdict: 'green' },
  ]);
  writeJsonl('hold-ledger/events.jsonl', [
    { id: 'H-cur', op: 'add', at: new Date(now - 2 * dayMs - 2 * hourMs).toISOString() },
    { id: 'H-cur', op: 'lift', at: new Date(now - 2 * dayMs).toISOString() },
    { id: 'H-prev', op: 'add', at: new Date(now - 9 * dayMs - 6 * hourMs).toISOString() },
    { id: 'H-prev', op: 'lift', at: new Date(now - 9 * dayMs).toISOString() },
  ]);
  writeJsonl('land-graph/ledger.jsonl', [
    { event: 'landed', mode: 'live', pr: 41001, at: new Date(now - dayMs).toISOString() },
    { event: 'landed', mode: 'live', pr: 40001, at: new Date(now - 9 * dayMs).toISOString() },
  ]);

  const passJsonRes = await side(state, state, ['status-board', '--json']);
  expect(passJsonRes.exitCode, passJsonRes.stderr).toBe(0);
  const passPayload = JSON.parse(passJsonRes.stdout) as { judgeWeekly: { verdict: string; currentWeek: { judgeWaitMedianMin: number; holdCloseMedianHours: number; judgeRounds: number }; delta: { judgeWaitMedianMin: number; holdCloseMedianHours: number } } };
  expect(passPayload.judgeWeekly.verdict).toBe('pass');
  expect(passPayload.judgeWeekly.currentWeek.judgeWaitMedianMin).toBe(20);
  expect(passPayload.judgeWeekly.currentWeek.holdCloseMedianHours).toBe(2);
  expect(passPayload.judgeWeekly.currentWeek.judgeRounds).toBe(1);
  expect(passPayload.judgeWeekly.delta.judgeWaitMedianMin).toBe(-30);
  expect(passPayload.judgeWeekly.delta.holdCloseMedianHours).toBe(-4);

  const passTextRes = await side(state, state, ['status-board']);
  expect(passTextRes.exitCode, passTextRes.stderr).toBe(0);
  expect(passTextRes.stdout).toContain('판정국 주간 효과(M7) [PASS]');
  expect(passTextRes.stdout).toContain('이번 주(7d)');
  expect(passTextRes.stdout).toContain('직전 주(7d)');

  // 3) Inject corrupt judge-events ledger → uncomputed comparison, unknown verdict
  writeFileSync(join(state, 'judge-events', 'events.jsonl'), '{broken-json\n');
  const errJsonRes = await side(state, state, ['status-board', '--json']);
  expect(errJsonRes.exitCode, errJsonRes.stderr).toBe(0);
  const errPayload = JSON.parse(errJsonRes.stdout) as { judgeWeekly: { verdict: string; sources: { judgeEvents: { status: string } }; delta: { judgeWaitMedianMin: number | null } } };
  expect(errPayload.judgeWeekly.verdict).toBe('unknown');
  expect(errPayload.judgeWeekly.sources.judgeEvents.status).toBe('error');
  expect(errPayload.judgeWeekly.delta.judgeWaitMedianMin).toBeNull();
}, 120_000);

test('local-only update-all reads federation retirements at dispatch time', async () => {
  const root = tempDir('els-retirement-');
  const prior = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const deps = buildUpdateAllDeps({ sender: () => 'OP', localOnly: true, progress: () => {} });
    const config = join(root, 'federation.yaml');
    writeFileSync(config, 'org: { seats: { OP: null, TC: {} } }');
    expect(deps.retiredSeats?.().has('OP')).toBe(true);
    expect(deps.retiredSeats?.().has('TC')).toBe(false);
    writeFileSync(config, 'org: { seats: { TC: null } }');
    expect(deps.retiredSeats?.().has('TC')).toBe(true);
  } finally {
    if (prior === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prior;
  }
});
