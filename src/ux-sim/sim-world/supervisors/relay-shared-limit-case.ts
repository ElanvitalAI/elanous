import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { generateDaemonKeyPair, serverIdFromPublicKey, type DaemonKeyPair } from '../../../relay/channel.js';
import { connectRelayHost } from '../../../relay/host-connector.js';
import { createRelayTrafficLedger } from '../../../relay/relay-traffic-ledger.js';
import type { RelaySceneProcesses } from './relay-scene-processes.js';

type Identity = { daemon: DaemonKeyPair; signing: KeyObject; serverId: string; publicKey: string; privateKey: string; user: string; member: string; token: string; owner?: boolean; fill: number };
type FetchResult = { status: number; bytes: Uint8Array; elapsed: number } | { error: string };
const CAP = 100_000;
const FILE_SIZE = 50_000;

async function start(root: string, processes: RelaySceneProcesses): Promise<{ child: ChildProcess; port: number }> {
  rmSync(join(root, 'all-hosts-ready'), { force: true });
  const fixtureEnv: Record<string, string | undefined> = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  delete fixtureEnv.ELANOUS_CONFIG_DIR;
  if (processes.signal.aborted) throw new Error('relay scene is stopping');
  const child = processes.child(spawn(process.execPath, [join(import.meta.dir, 'relay-shared-limit-server.ts'), root], { stdio: ['pipe', 'pipe', 'pipe'], env: fixtureEnv as NodeJS.ProcessEnv }));
  if (!child.stdout || !child.stderr) throw new Error('shared relay process streams unavailable');
  let errorText = '';
  child.stderr.on('data', chunk => { errorText = (errorText + String(chunk)).slice(-4096); });
  const lines = createInterface({ input: child.stdout });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('shared relay startup timed out')), 10_000);
      lines.once('line', value => { clearTimeout(timer); const n = Number(value); if (Number.isInteger(n) && n > 0 && n < 65536) resolve(n); else reject(new Error('invalid relay port')); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`shared relay exited ${code}: ${errorText}`)); });
    });
    return { child, port };
  } catch (error) { child.kill('SIGTERM'); throw error; }
  finally { lines.close(); }
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  await Promise.race([ended, new Promise<void>(resolve => setTimeout(resolve, 3000))]);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await ended; }
}

function setClock(root: string, minute: number): void {
  const next = join(root, 'clock-next.txt');
  writeFileSync(next, String(minute * 60_000), { mode: 0o600 });
  renameSync(next, join(root, 'clock.txt'));
}

function usage(root: string, minute: number): { ingressBytes: number; egressBytes: number } {
  const store = createRelayTrafficLedger(join(root, 'usage.sqlite'), root);
  try { return store.read('shared-member', minute); } finally { store.close(); }
}

async function hosts(port: number, entries: Identity[], root: string) {
  const connections = await Promise.all(entries.map(entry => connectRelayHost({ relayUrl: `ws://127.0.0.1:${port}/host`,
    daemonKeys: entry.daemon, hostSigningKey: entry.signing, getMemberToken: () => entry.token,
    handleRequest: () => new Response(new Uint8Array(FILE_SIZE).fill(entry.fill), { headers: { 'content-type': 'application/octet-stream' } }),
  })));
  const deadline = Date.now() + 5000;
  while (!existsSync(join(root, 'all-hosts-ready')) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  if (!existsSync(join(root, 'all-hosts-ready'))) {
    for (const connection of connections) connection.close();
    throw new Error('public host keys were not accepted');
  }
  return connections;
}

async function request(port: number, entry: Identity, signal: AbortSignal): Promise<FetchResult> {
  const started = Date.now();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/file`, { headers: {
      host: `notes--${entry.user}.elanous.app`, authorization: `Bearer ${entry.token}`,
    }, signal });
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()), elapsed: Date.now() - started };
  } catch (error) { return { error: String(error) }; }
}

async function launchFlood(port: number, entry: Identity) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/client?serverId=${entry.serverId}`, [entry.token]);
  const controls: Record<string, unknown>[] = [];
  socket.addEventListener('message', event => { if (typeof event.data === 'string') controls.push(JSON.parse(event.data)); });
  const next = async (type: string) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const index = controls.findIndex(value => value.type === type);
      if (index >= 0) return controls.splice(index, 1)[0]!;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`missing flood ${type}`);
  };
  await next('connected');
  socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: randomUUID(), bytes: CAP, trafficClass: 'bulk' }));
  if ((await next('client-frame-credit-result')).status !== 'wait') throw new Error('flood sender did not receive wait');
  let stopped = false;
  const done = (async () => {
    const frame = new Uint8Array(1024).fill(91);
    for (let i = 0; i < 5120 && !stopped; i++) {
      if (socket.readyState !== WebSocket.OPEN) return `flood sender closed after ${i} frames`;
      socket.send(frame);
      if (i % 64 === 63) await new Promise(resolve => setTimeout(resolve, 100));
    }
    return undefined;
  })();
  return { socket, done, stop() { stopped = true; socket.close(); } };
}

/** Five independently authenticated real hosts, a listed owner and another member, across a relay restart. */
export async function checkSharedRelayLimit(universeRoot: string, recordPeak: (bytes: number) => void, processes: RelaySceneProcesses): Promise<string | undefined> {
  const root = join(universeRoot, 'shared-limit');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const entries: Identity[] = [];
  for (let i = 0; i < 7; i++) {
    const daemon = await generateDaemonKeyPair(new Uint8Array(32).fill(50 + i));
    const keys = generateKeyPairSync('ed25519');
    const member = i < 5 ? 'shared-member' : i === 5 ? 'other-member' : 'listed-owner';
    entries.push({ daemon, signing: keys.privateKey, serverId: serverIdFromPublicKey(daemon.publicKey),
      publicKey: (keys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url'),
      privateKey: (keys.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url'),
      user: i < 5 ? `member${i}` : i === 5 ? 'other' : 'owner', member,
      token: i < 5 ? 'emt_member' : i === 5 ? 'emt_other' : 'emt_owner', owner: i === 6, fill: i + 1 });
  }
  writeFileSync(join(root, 'fixture.json'), JSON.stringify(entries.map(({ serverId, publicKey, privateKey, user, member, owner }) => ({ serverId, publicKey, privateKey, user, member, owner }))), { mode: 0o600 });
  setClock(root, 0);
  let relay: Awaited<ReturnType<typeof start>> | undefined;
  let connections: Awaited<ReturnType<typeof hosts>> = [];
  let flood: Awaited<ReturnType<typeof launchFlood>> | undefined;
  const abortFirst = new AbortController();
  const abortSecond = new AbortController();
  try {
    relay = await start(root, processes);
    connections = await hosts(relay.port, entries, root);
    let firstSettled = 0;
    const first = entries.slice(0, 5).map(entry => request(relay!.port, entry, abortFirst.signal).then(result => { firstSettled++; return result; }));
    await new Promise(resolve => setTimeout(resolve, 600));
    if (firstSettled === 5) return `expected five computers to share one exhausted limit; all requests ended: ${JSON.stringify((await Promise.all(first)).map(value => 'error' in value ? value : { status: value.status, bytes: value.bytes.length }))}`;
    flood = await launchFlood(relay.port, entries[0]!);
    const [other, owner] = await Promise.all([request(relay.port, entries[5]!, AbortSignal.timeout(1000)), request(relay.port, entries[6]!, AbortSignal.timeout(1000))]);
    for (const [entry, result] of [[entries[5]!, other], [entries[6]!, owner]] as const) {
      if ('error' in result || result.status !== 200 || result.bytes.length !== FILE_SIZE || result.bytes.some(byte => byte !== entry.fill) || result.elapsed >= 1000)
        return `expected ${entry.member} to continue independently; observed ${'error' in result ? result.error : `HTTP ${result.status}, ${result.bytes.length} bytes, ${result.elapsed}ms`}`;
    }
    const floodError = await flood.done;
    if (floodError) return floodError;
    if (flood.socket.readyState !== WebSocket.OPEN) return 'expected the flood sender to stay connected';
    relay.child.stdin?.write('stats\n');
    const statsPath = join(root, 'shared-stats.json');
    const statsDeadline = Date.now() + 3000;
    while (!existsSync(statsPath) && Date.now() < statsDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (!existsSync(statsPath)) return 'expected shared relay waiting-memory statistics';
    const stats = JSON.parse(readFileSync(statsPath, 'utf8')) as { peakWaitingBytes?: unknown };
    if (typeof stats.peakWaitingBytes !== 'number') return 'expected a numeric shared relay waiting-memory peak';
    recordPeak(stats.peakWaitingBytes);
    if (stats.peakWaitingBytes > 641 * 1024 * 1024) return `shared relay waiting bytes exceeded the bound: ${stats.peakWaitingBytes}`;
    flood.stop(); flood = undefined;
    abortFirst.abort();
    for (const host of connections) host.close();
    connections = [];
    await stop(relay.child);
    await Promise.all(first);
    const before = usage(root, 0);
    if (before.ingressBytes + before.egressBytes <= 0 || before.ingressBytes + before.egressBytes > CAP)
      return `expected first-minute shared usage within 1..${CAP}; observed ${before.ingressBytes + before.egressBytes}`;
    relay = await start(root, processes);
    const restored = usage(root, 0);
    if (restored.ingressBytes !== before.ingressBytes || restored.egressBytes !== before.egressBytes)
      return `expected exact persisted usage after restart; observed ${JSON.stringify(restored)} instead of ${JSON.stringify(before)}`;
    connections = await hosts(relay.port, entries, root);
    let secondSettled = 0;
    const second = entries.slice(0, 5).map(entry => request(relay!.port, entry, abortSecond.signal).then(result => { secondSettled++; return result; }));
    await new Promise(resolve => setTimeout(resolve, 600));
    if (secondSettled === 5) return `expected the restart not to grant five fresh transfers in the same minute; all requests ended: ${JSON.stringify((await Promise.all(second)).map(value => 'error' in value ? value : { status: value.status, bytes: value.bytes.length }))}`;
    // A 50 KB frame consumes more than half the bulk share, so each of the
    // five computers may require its own minute after the restart.
    for (let minute = 1; minute <= 5 && secondSettled < 5; minute++) {
      setClock(root, minute);
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    const result = await Promise.race([Promise.all(second), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 5000))]);
    if (!result) return 'expected all five transfers to finish after advancing the clock';
    for (let i = 0; i < result.length; i++) {
      const item = result[i]!;
      if ('error' in item || item.status !== 200 || item.bytes.length !== FILE_SIZE || item.bytes.some(byte => byte !== entries[i]!.fill))
        return `expected complete computer ${i} response; observed ${'error' in item ? item.error : `HTTP ${item.status}, ${item.bytes.length} bytes`}`;
    }
    for (let minute = 0; minute <= 5; minute++) {
      const value = usage(root, minute);
      if (value.ingressBytes + value.egressBytes > CAP)
        return `expected minute ${minute} at most ${CAP} bytes; observed ${value.ingressBytes + value.egressBytes}`;
    }
    return undefined;
  } catch (error) { return `expected five hosts to share a persistent member limit; observed ${String(error)}`; }
  finally {
    abortFirst.abort(); abortSecond.abort();
    flood?.stop();
    for (const host of connections) host.close();
    if (relay) await stop(relay.child);
  }
}
