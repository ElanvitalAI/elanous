// Every case drives separate relay processes; the large file uses the real host connector.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { acceptDaemonChannel, challengeMessage, createPhoneChannel, generateDaemonKeyPair, serverIdFromPublicKey } from '../../../relay/channel.js';
import { MuxDecoder, MuxEncoder, MuxStreamState } from '../../../relay/mux.js';
import { connectRelayHost } from '../../../relay/host-connector.js';
import { bunSpawnPty } from '../../../pty-shell/bun-native-pty.js';
import { checkSharedRelayLimit } from './relay-shared-limit-case.js';
import { RelaySceneProcesses } from './relay-scene-processes.js';
import type { SimWorldScenario } from '../types.js';

// Three full minutes over the limit. The relay's one MiB a second for each connection sets the real time.
const FILE_BYTES = 60_000_000;
const CHUNK_BYTES = 32 * 1024;

function fileStream(): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset === FILE_BYTES) { controller.close(); return; }
      const part = new Uint8Array(Math.min(CHUNK_BYTES, FILE_BYTES - offset));
      for (let i = 0; i < part.length; i++) part[i] = (offset + i) % 251;
      offset += part.length;
      controller.enqueue(part);
    },
  });
}

async function expectedHash(): Promise<string> {
  const hash = createHash('sha256');
  const reader = fileStream().getReader();
  for (;;) {
    const part = await reader.read();
    if (part.done) return hash.digest('hex');
    hash.update(part.value);
  }
}

async function startChild(processes: RelaySceneProcesses, root: string, serverId: string, key: string, privateKeyDer: string, limit?: number | 'measure-only' | 'paced' | 'paced-small' | 'old-small' | 'legacy-minute', listedOwner = false): Promise<{ child: ChildProcess; port: number }> {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (existsSync(join(root, 'host-ready'))) unlinkSync(join(root, 'host-ready'));
  if (existsSync(join(root, 'pacing-stats.json'))) unlinkSync(join(root, 'pacing-stats.json'));
  const args = [join(import.meta.dir, 'relay-limit-slows-server.ts'), root, serverId, key, privateKeyDer];
  if (limit !== undefined) args.push(String(limit));
  if (listedOwner) { if (limit === undefined) throw new Error('listed owner fixture needs a limit'); args.push('owner'); }
  const fixtureEnv: Record<string, string | undefined> = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  delete fixtureEnv.ELANOUS_CONFIG_DIR;
  if (processes.signal.aborted) throw new Error('relay scene is stopping');
  const child = processes.child(spawn(process.execPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'], env: fixtureEnv as NodeJS.ProcessEnv,
  }));
  if (!child.stdout || !child.stderr) throw new Error('relay child streams missing');
  let errors = '';
  child.stderr.on('data', chunk => { errors = (errors + String(chunk)).slice(-4096); });
  const lines = createInterface({ input: child.stdout });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('relay child startup timed out')), 10_000);
      lines.once('line', line => {
        clearTimeout(timer);
        const value = Number(line);
        if (!Number.isInteger(value) || value < 1 || value > 65535) reject(new Error(`invalid relay port: ${line}`));
        else resolve(value);
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`relay child exited ${code}: ${errors}`)); });
    });
    return { child, port };
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  } finally { lines.close(); }
}

async function waitHostReady(root: string): Promise<void> {
  const path = join(root, 'host-ready');
  const deadline = Date.now() + 5000;
  while (!existsSync(path) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  if (!existsSync(path)) throw new Error('public host key was not accepted');
}

async function checkLargeTransfer(processes: RelaySceneProcesses, root: string, recordProgress: (bytes: number, elapsedMs: number) => void): Promise<string | undefined> {
    const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(17));
    const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
    const signing = generateKeyPairSync('ed25519');
    const key = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKeyDer = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
    const { child, port } = await startChild(processes, join(root, 'large'), serverId, key, privateKeyDer, 'paced');
    let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
    let terminal: ReturnType<typeof bunSpawnPty> | undefined;
    let bytes = 0;
    let started = 0;
    const abort = new AbortController();
    processes.signal.addEventListener('abort', () => abort.abort(), { once: true });
    try {
      const pty = terminal = processes.terminal(bunSpawnPty('/bin/sh', ['-c', 'stty -echo; exec cat'], { cwd: root }));
      host = await connectRelayHost({
        relayUrl: `ws://127.0.0.1:${port}/host`, daemonKeys, hostSigningKey: signing.privateKey,
        getMemberToken: () => 'emt_fixture',
        handleRequest: async request => {
          const url = new URL(request.url);
          if (url.pathname !== '/terminal-key')
            return new Response(fileStream(), { headers: { 'content-type': 'application/octet-stream' } });
          const marker = url.searchParams.get('key') ?? '';
          if (!/^relay-key-[0-9]+$/.test(marker)) return new Response('bad key', { status: 400 });
          return await new Promise<Response>((resolve, reject) => {
            let received = '';
            const timer = setTimeout(() => { subscription.dispose(); reject(new Error('PTY echo timed out')); }, 900);
            const subscription = pty.onData(data => {
              received = (received + data).slice(-4096);
              if (received.includes(marker)) { clearTimeout(timer); subscription.dispose(); resolve(new Response(marker)); }
            });
            pty.write(`${marker}\n`);
          });
        },
      });
      await waitHostReady(join(root, 'large'));
      const timer = setTimeout(() => abort.abort(), 200_000);
      const expired = new Promise<never>((_, reject) => {
        if (abort.signal.aborted) reject(new Error('large transfer deadline expired'));
        else abort.signal.addEventListener('abort', () => reject(new Error('large transfer deadline expired')), { once: true });
      });
      started = Date.now();
      let response: Response;
      try {
        response = await Promise.race([fetch(`http://127.0.0.1:${port}/file`, {
          headers: { host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture' }, signal: abort.signal,
        }), expired]);
        if (response.status !== 200 || !response.body) {
          return `expected 200 and ${FILE_BYTES} file bytes; observed HTTP ${response.status}`;
        }
        const hash = createHash('sha256');
        const thresholds = [10_000_000, 22_000_000, 34_000_000, 46_000_000, 57_000_000];
        const probes: Promise<string | undefined>[] = [];
        const reader = response.body.getReader();
        for (;;) {
          const part = await Promise.race([reader.read(), expired]);
          if (part.done) break;
          bytes += part.value.length;
          hash.update(part.value);
          while (thresholds.length && bytes >= thresholds[0]!) {
            thresholds.shift();
            recordProgress(bytes, Date.now() - started);
            const marker = `relay-key-${probes.length}`;
            const began = Date.now();
            probes.push(fetch(`http://127.0.0.1:${port}/terminal-key?key=${marker}`, { headers: {
              host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture',
            }, signal: AbortSignal.timeout(1000) }).then(async result => {
              const reply = await result.text();
              const elapsed = Date.now() - began;
              return result.status === 200 && reply === marker && elapsed < 1000
                ? undefined : `expected PTY key ${marker} under 1000ms; observed HTTP ${result.status}, ${elapsed}ms, ${JSON.stringify(reply)}`;
            }).catch(error => `expected PTY key ${marker} under 1000ms; observed ${String(error)}`));
          }
        }
        const probeFailures = (await Promise.all(probes)).filter((value): value is string => value !== undefined);
        if (probes.length !== 5 || probeFailures.length) return probeFailures[0] ?? `expected 5 PTY probes; observed ${probes.length}`;
        const actualHash = hash.digest('hex');
        const expected = await expectedHash();
        if (abort.signal.aborted) throw new Error('large transfer deadline expired');
        if (bytes !== FILE_BYTES || actualHash !== expected) {
          return `expected ${FILE_BYTES} bytes sha256 ${expected}; observed ${bytes} bytes sha256 ${actualHash}`;
        }
        const simulatedMinutes = (Date.now() - started) / 22_000;
        if (simulatedMinutes < 2 || simulatedMinutes > 6)
          return `expected roughly three simulated minutes; observed ${simulatedMinutes.toFixed(2)}`;
        if (host.readyState !== WebSocket.OPEN) return 'expected host connection open after transfer; observed closed';
      } finally { clearTimeout(timer); }
      return undefined;
    } catch (error) {
      return `expected the complete transfer on an open connection; observed ${String(error)} after ${bytes} bytes in ${started ? Date.now() - started : 0}ms`;
    } finally {
      abort.abort();
      host?.close();
      try { terminal?.kill(); } catch { /* already stopped */ }
      child.kill('SIGTERM');
    }
}

async function checkRefusedPages(processes: RelaySceneProcesses, root: string): Promise<string | undefined> {
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(19));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const key = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKeyDer = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const { child, port } = await startChild(processes, join(root, 'pages'), serverId, key, privateKeyDer, 1);
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  try {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_fixture',
      handleRequest: () => new Response('unexpected upstream response') });
    await waitHostReady(join(root, 'pages'));
    for (const [language, sentence] of [
      ['ko', '지금은 전송량이 많아 잠시 뒤에 이어집니다. 1분 뒤 다시 열어 주세요.'],
      ['en', 'A lot of data is moving right now. Please open this again in a minute.'],
    ] as const) {
      for (const accept of ['text/html', 'application/json']) {
        const response = await fetch(`http://127.0.0.1:${port}/file`, { headers: {
          host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture',
          accept, 'accept-language': language,
        }, signal: AbortSignal.timeout(10_000) });
        const body = await response.text();
        const contentType = response.headers.get('content-type') ?? '';
        if (response.status !== 429 || !body.includes(sentence) || !contentType.includes(accept) || !response.headers.get('retry-after')) {
          return `expected localized ${language} ${accept} refusal with Retry-After; observed HTTP ${response.status}, content-type ${contentType}, body ${JSON.stringify(body.slice(0, 200))}`;
        }
        if (accept === 'application/json') {
          try { JSON.parse(body); } catch { return `expected valid ${language} JSON refusal; observed ${JSON.stringify(body.slice(0, 200))}`; }
        }
      }
    }
    return undefined;
  } catch (error) {
    return `expected localized refusal; observed ${String(error)}`;
  } finally {
    host?.close();
    child.kill('SIGTERM');
  }
}

async function checkIgnoredWait(processes: RelaySceneProcesses, root: string, recordPeak: (bytes: number) => void): Promise<string | undefined> {
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(27));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const key = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKeyDer = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const { child, port } = await startChild(processes, join(root, 'ignored-wait'), serverId, key, privateKeyDer, 'paced-small');
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  let socket: WebSocket | undefined;
  const forwarded: Uint8Array[] = [];
  try {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_fixture', handleRequest: () => undefined,
      webSocketFactory(url, protocols) {
        const hostSocket = new WebSocket(url, protocols);
        hostSocket.binaryType = 'arraybuffer';
        hostSocket.addEventListener('message', event => {
          if (event.data instanceof ArrayBuffer && event.data.byteLength === 1028)
            forwarded.push(new Uint8Array(event.data).slice(4));
        });
        return hostSocket;
      },
    });
    socket = new WebSocket(`ws://127.0.0.1:${port}/client?serverId=${serverId}`, ['emt_fixture']);
    const messages: Record<string, unknown>[] = [];
    socket.addEventListener('message', event => { if (typeof event.data === 'string') messages.push(JSON.parse(event.data)); });
    const next = async (type: string) => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const index = messages.findIndex(value => value.type === type);
        if (index >= 0) return messages.splice(index, 1)[0]!;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`missing ${type}`);
    };
    await next('connected');
    // The relay cannot inspect ciphertext. A sender claiming its payload is
    // text must still exhaust the small, persisted text share.
    socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: randomUUID(), bytes: 409, trafficClass: 'text' }));
    if ((await next('client-frame-credit-result')).status !== 'granted') return 'expected the first text share to be granted';
    socket.send(new Uint8Array(409));
    socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: randomUUID(), bytes: 1, trafficClass: 'text' }));
    if ((await next('client-frame-credit-result')).status !== 'wait') return 'expected text-labelled data to stop at its share';
    socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: randomUUID(), bytes: 8192, trafficClass: 'bulk' }));
    if ((await next('client-frame-credit-result')).status !== 'wait') return 'expected sender to receive a wait response';
    for (let i = 0; i < 10 && socket.readyState === WebSocket.OPEN; i++) socket.send(new Uint8Array(1024).fill(i + 1));
    await new Promise(resolve => setTimeout(resolve, 300));
    child.stdin?.write('stats\n');
    const statsPath = join(root, 'ignored-wait', 'pacing-stats.json');
    const statsDeadline = Date.now() + 3000;
    while (!existsSync(statsPath) && Date.now() < statsDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (!existsSync(statsPath)) return 'expected a waiting-memory measurement; observed no relay statistics';
    const stats = JSON.parse(readFileSync(statsPath, 'utf8')) as { peakWaitingBytes?: unknown };
    if (typeof stats.peakWaitingBytes !== 'number') return 'expected a numeric waiting-memory peak';
    recordPeak(stats.peakWaitingBytes);
    if (stats.peakWaitingBytes > 641 * 1024 * 1024) return `expected waiting memory at most 672137216 bytes; observed ${stats.peakWaitingBytes}`;
    if (socket.readyState !== WebSocket.OPEN) return 'expected an uncooperative sender to remain connected after its wait; observed the client close';
    child.stdin?.write('advance\n');
    await next('traffic-resume');
    const deliveryDeadline = Date.now() + 3000;
    while (forwarded.length < 10 && Date.now() < deliveryDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (forwarded.length !== 10 || forwarded.some((frame, index) => frame.some(byte => byte !== index + 1)))
      return `expected 10 ordered frames after resuming; observed ${forwarded.length}`;
    if (socket.readyState !== WebSocket.OPEN) return 'expected the resumed sender to stay connected';
    // Keep sending more than the 4 MiB member queue while respecting the
    // independent 1 MiB/s connection guard. TCP backpressure must stop relay
    // accumulation even if the sender ignores the wait notification.
    socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: randomUUID(), bytes: 8192, trafficClass: 'bulk' }));
    if ((await next('client-frame-credit-result')).status !== 'wait') return 'expected the flood sender to receive a wait response';
    const frame = new Uint8Array(1024).fill(37);
    for (let i = 0; i < 5120; i++) {
      if (socket.readyState !== WebSocket.OPEN) return `expected a connected flood sender; closed after ${i} frames`;
      socket.send(frame);
      if (i % 64 === 63) await new Promise(resolve => setTimeout(resolve, 100));
    }
    await new Promise(resolve => setTimeout(resolve, 300));
    unlinkSync(statsPath);
    child.stdin?.write('stats\n');
    const floodDeadline = Date.now() + 3000;
    while (!existsSync(statsPath) && Date.now() < floodDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (!existsSync(statsPath)) return 'expected flood waiting-memory statistics';
    const floodStats = JSON.parse(readFileSync(statsPath, 'utf8')) as { peakWaitingBytes?: unknown };
    if (typeof floodStats.peakWaitingBytes !== 'number') return 'expected a numeric flood waiting-memory peak';
    recordPeak(floodStats.peakWaitingBytes);
    if (floodStats.peakWaitingBytes > 641 * 1024 * 1024) return `expected waiting memory at most 672137216 bytes; observed ${floodStats.peakWaitingBytes}`;
    if (socket.readyState !== WebSocket.OPEN) return 'expected the flood sender to remain connected while paused';
    return undefined;
  } catch (error) { return `expected bounded waiting for an uncooperative sender; observed ${String(error)}`; }
  finally { socket?.close(); host?.close(); child.kill('SIGTERM'); }
}

async function checkPacedPublicCapacity(processes: RelaySceneProcesses, root: string): Promise<string | undefined> {
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(30));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const key = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKey = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const fixtureRoot = join(root, 'public-capacity');
  const { child, port } = await startChild(processes, fixtureRoot, serverId, key, privateKey, 'paced');
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  const abort = new AbortController();
  const requests: Promise<unknown>[] = [];
  let received = 0;
  try {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_fixture',
      handleRequest: request => new Promise<Response>(resolve => {
        received++;
        if (request.signal.aborted) resolve(new Response('cancelled', { status: 499 }));
        else request.signal.addEventListener('abort', () => resolve(new Response('cancelled', { status: 499 })), { once: true });
      }) });
    await waitHostReady(fixtureRoot);
    const headers = { host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture' };
    for (let i = 0; i < 8; i++) requests.push(fetch(`http://127.0.0.1:${port}/held`, { headers, signal: abort.signal }).catch(() => undefined));
    const deadline = Date.now() + 5000;
    while (received < 8 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (received !== 8) return `expected eight occupied public slots; observed ${received}`;
    for (const [language, accept, sentence] of [
      ['ko', 'text/html', '지금은 전송량이 많아 잠시 뒤에 이어집니다. 1분 뒤 다시 열어 주세요.'],
      ['en', 'application/json', 'A lot of data is moving right now. Please open this again in a minute.'],
    ] as const) {
      const response = await fetch(`http://127.0.0.1:${port}/overflow`, {
        headers: { ...headers, accept, 'accept-language': language }, signal: AbortSignal.timeout(3000),
      });
      const body = await response.text();
      if (response.status !== 429 || !(response.headers.get('content-type') ?? '').includes(accept) ||
          !response.headers.get('retry-after') || !body.includes(sentence))
        return `expected localized ${language} capacity refusal; observed HTTP ${response.status}, ${body.slice(0, 200)}`;
      if (accept === 'application/json') { try { JSON.parse(body); } catch { return 'expected capacity refusal JSON'; } }
    }
    return undefined;
  } catch (error) { return `expected bounded public capacity refusal; observed ${String(error)}`; }
  finally { abort.abort(); await Promise.all(requests); host?.close(); child.kill('SIGTERM'); }
}

// Probe the encrypted WebSocket mux route used by interactive clients. This is
// transport coverage only; it does not replace the real application terminal case.
export async function checkLegacyHost(processes: RelaySceneProcesses, root: string, overrun = false, recordPeak?: (bytes: number) => void, legacyMinute = false): Promise<string | undefined> {
  const daemon = await generateDaemonKeyPair(new Uint8Array(32).fill(28));
  const serverId = serverIdFromPublicKey(daemon.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const publicKey = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKey = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const fixtureRoot = join(root, legacyMinute ? 'legacy-minute' : overrun ? 'legacy-overrun' : 'legacy-host');
  const { child, port } = await startChild(processes, fixtureRoot, serverId, publicKey, privateKey, legacyMinute ? 'legacy-minute' : 'paced-small');
  let host: WebSocket | undefined;
  let client: WebSocket | undefined;
  const monitor = (socket: WebSocket) => {
    const messages: Array<string | Uint8Array> = [];
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', event => {
      if (typeof event.data === 'string') messages.push(event.data);
      else if (event.data instanceof ArrayBuffer) messages.push(new Uint8Array(event.data));
    });
    return async (accept: (value: string | Uint8Array) => boolean) => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const index = messages.findIndex(accept);
        if (index >= 0) return messages.splice(index, 1)[0]!;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('legacy frame timed out');
    };
  };
  try {
    host = new WebSocket(`ws://127.0.0.1:${port}/host?serverId=${serverId}`, ['emt_fixture']);
    const hostNext = monitor(host);
    const challenge = JSON.parse(await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'challenge') as string) as { nonce: string };
    host.send(JSON.stringify({ type: 'auth', publicKey,
      signature: sign(null, challengeMessage(serverId, challenge.nonce), signing.privateKey).toString('base64url') }));
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'authenticated');
    client = new WebSocket(`ws://127.0.0.1:${port}/client?serverId=${serverId}`, ['emt_fixture']);
    const clientNext = monitor(client);
    const connected = JSON.parse(await clientNext(value => typeof value === 'string' && JSON.parse(value).type === 'connected') as string) as { clientId: number };
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'client-connected');
    for (let i = 0; i < 7; i++) client.send(new Uint8Array(1024));
    for (let i = 0; i < 7; i++) await hostNext(value => value instanceof Uint8Array && value.length === 1028);
    if (legacyMinute) {
      client.send(new Uint8Array(1024));
      await hostNext(value => value instanceof Uint8Array && value.length === 1028);
      client.send(new Uint8Array(1024).fill(9));
      await clientNext(value => typeof value === 'string' && JSON.parse(value).type === 'traffic-wait');
      await new Promise(resolve => setTimeout(resolve, 300));
      if (client.readyState !== WebSocket.OPEN) return 'minute-limit connection closed while waiting';
      child.stdin?.write('advance\n');
      const forwarded = await hostNext(value => value instanceof Uint8Array && value.length === 1028) as Uint8Array;
      if (forwarded.slice(4).some(byte => byte !== 9)) return 'minute-limit frame was not preserved';
      if (client.readyState !== WebSocket.OPEN) return 'minute-limit connection closed after resuming';
      return undefined;
    }
    for (let i = 0; i < 3; i++) {
      const frame = new Uint8Array(1028);
      new DataView(frame.buffer).setUint32(0, connected.clientId, false);
      frame.fill(i + 1, 4);
      host.send(frame);
    }
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'client-traffic-wait');
    if (client.readyState !== WebSocket.OPEN || host.readyState !== WebSocket.OPEN) return 'expected legacy host and client to remain connected while waiting';
    child.stdin?.write('advance\n');
    for (let i = 0; i < 3; i++) {
      const frame = await clientNext(value => value instanceof Uint8Array) as Uint8Array;
      if (frame.length !== 1024 || frame.some(byte => byte !== i + 1)) return `expected legacy frame ${i + 1} intact and ordered`;
    }
    if (client.readyState !== WebSocket.OPEN || host.readyState !== WebSocket.OPEN) return 'expected legacy connections open after resuming';
    if (overrun) {
      const frame = new Uint8Array(1028);
      new DataView(frame.buffer).setUint32(0, connected.clientId, false);
      frame.fill(37, 4);
      let sent = 0;
      for (; sent < 5120 && host.readyState === WebSocket.OPEN && client.readyState === WebSocket.OPEN; sent++) {
        host.send(frame);
        if (sent % 64 === 63) await new Promise(resolve => setTimeout(resolve, 100));
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      child.stdin?.write('stats\n');
      const statsPath = join(fixtureRoot, 'pacing-stats.json');
      const deadline = Date.now() + 3000;
      while (!existsSync(statsPath) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      if (!existsSync(statsPath)) return 'expected legacy host overrun memory statistics';
      const stats = JSON.parse(readFileSync(statsPath, 'utf8')) as { peakWaitingBytes?: unknown; peakLegacyOutboundPerMember?: unknown };
      if (typeof stats.peakWaitingBytes !== 'number' || typeof stats.peakLegacyOutboundPerMember !== 'number') return 'expected numeric legacy host memory peaks';
      recordPeak?.(stats.peakWaitingBytes);
      if (stats.peakWaitingBytes > 641 * 1024 * 1024 || stats.peakLegacyOutboundPerMember > 4 * 1024 * 1024)
        return `expected bounded legacy waiting data; observed global ${stats.peakWaitingBytes}, member ${stats.peakLegacyOutboundPerMember}`;
      // An older computer does not know «wait». The relay holds a bounded amount
      // for it; past that only this one browser connection ends, never the computer.
      if (sent < 1024) return `expected the relay to hold an older computer's data for a while; only ${sent} frames were taken`;
      if (host.readyState !== WebSocket.OPEN) return `expected the older computer to stay connected; host state ${host.readyState}`;
    }
    return undefined;
  } catch (error) { return `expected a legacy host to resume ordered frames; observed ${String(error)}`; }
  finally { client?.close(); host?.close(); child.kill('SIGTERM'); }
}

async function checkLegacyPublic(processes: RelaySceneProcesses, root: string): Promise<string | undefined> {
  const daemon = await generateDaemonKeyPair(new Uint8Array(32).fill(30));
  const serverId = serverIdFromPublicKey(daemon.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const publicKey = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKey = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const { child, port } = await startChild(processes, join(root, 'legacy-public'), serverId, publicKey, privateKey, 'paced-small');
  let host: WebSocket | undefined;
  let client: WebSocket | undefined;
  const abort = new AbortController();
  const monitor = (socket: WebSocket) => {
    const messages: Array<string | Uint8Array> = [];
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', event => {
      if (typeof event.data === 'string') messages.push(event.data);
      else if (event.data instanceof ArrayBuffer) messages.push(new Uint8Array(event.data));
    });
    return async (accept: (value: string | Uint8Array) => boolean) => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const index = messages.findIndex(accept);
        if (index >= 0) return messages.splice(index, 1)[0]!;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('legacy public frame timed out');
    };
  };
  try {
    host = new WebSocket(`ws://127.0.0.1:${port}/host?serverId=${serverId}`, ['emt_fixture']);
    const hostNext = monitor(host);
    const challenge = JSON.parse(await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'challenge') as string) as { nonce: string };
    host.send(JSON.stringify({ type: 'auth', publicKey,
      signature: sign(null, challengeMessage(serverId, challenge.nonce), signing.privateKey).toString('base64url') }));
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'authenticated');
    host.send(JSON.stringify({ type: 'host-public-key', publicKey: Buffer.from(daemon.publicKey).toString('base64url') }));
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'host-public-key-accepted');
    client = new WebSocket(`ws://127.0.0.1:${port}/client?serverId=${serverId}`, ['emt_fixture']);
    const clientNext = monitor(client);
    await clientNext(value => typeof value === 'string' && JSON.parse(value).type === 'connected');
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'client-connected');
    for (let i = 0; i < 7; i++) client.send(new Uint8Array(1024));
    client.send(new Uint8Array(500));
    for (let i = 0; i < 7; i++) await hostNext(value => value instanceof Uint8Array && value.length === 1028);
    await hostNext(value => value instanceof Uint8Array && value.length === 504);
    const response = fetch(`http://127.0.0.1:${port}/file`, { headers: {
      host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture',
    }, signal: abort.signal }).catch(() => undefined);
    const taggedKey = await hostNext(value => value instanceof Uint8Array && value.length === 36) as Uint8Array;
    const clientId = new DataView(taggedKey.buffer, taggedKey.byteOffset, 4).getUint32(0, false);
    const accepted = await acceptDaemonChannel(daemon, taggedKey.subarray(4));
    if (!accepted.ok) return `legacy public channel rejected: ${accepted.reason}`;
    const channel = accepted.value;
    const streams = new MuxStreamState();
    const decoder = new MuxDecoder(streams);
    const encoder = new MuxEncoder(streams);
    for (const expected of ['open', 'end']) {
      const frame = await hostNext(value => value instanceof Uint8Array && value.length > 4 && new DataView(value.buffer, value.byteOffset, 4).getUint32(0, false) === clientId) as Uint8Array;
      const opened = channel.open(frame.subarray(4));
      if (!opened.ok) return `legacy public request decryption failed: ${opened.reason}`;
      const decoded = decoder.decode(opened.value);
      if (!decoded.ok || decoded.value.kind !== expected) return `expected legacy public ${expected} frame`;
    }
    const send = (frame: Parameters<typeof encoder.encode>[0]) => {
      const encoded = encoder.encode(frame);
      if (!encoded.ok) throw new Error(encoded.reason);
      const sealed = channel.seal(encoded.value);
      if (!sealed.ok) throw new Error(sealed.reason);
      const tagged = new Uint8Array(sealed.value.length + 4);
      new DataView(tagged.buffer).setUint32(0, clientId, false);
      tagged.set(sealed.value, 4);
      host!.send(tagged);
    };
    const envelope = { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('legacy page').toString('base64') };
    send({ streamId: 1, kind: 'data', data: new TextEncoder().encode(JSON.stringify(envelope)) });
    send({ streamId: 1, kind: 'close', reason: '' });
    await hostNext(value => typeof value === 'string' && JSON.parse(value).type === 'client-traffic-wait');
    child.stdin?.write('advance\n');
    const received = await Promise.race([response, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 3000))]);
    if (!received) return 'legacy public response did not resume';
    const body = await received.text();
    if (received.status !== 200 || body !== 'legacy page') return `expected legacy page intact; observed HTTP ${received.status}`;
    if (host.readyState !== WebSocket.OPEN || client.readyState !== WebSocket.OPEN) return 'expected legacy host and client open after public response';
    return undefined;
  } catch (error) { return `expected legacy public response to wait and resume; observed ${String(error)}`; }
  finally { abort.abort(); client?.close(); host?.close(); child.kill('SIGTERM'); }
}

async function checkListedOwner(processes: RelaySceneProcesses, root: string): Promise<string | undefined> {
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(29));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const key = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKeyDer = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const { child, port } = await startChild(processes, join(root, 'listed-owner'), serverId, key, privateKeyDer, 1, true);
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  try {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_fixture',
      handleRequest: () => new Response('owner traffic') });
    await waitHostReady(join(root, 'listed-owner'));
    const headers = { host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture' };
    const response = await fetch(`http://127.0.0.1:${port}/file`, { headers, signal: AbortSignal.timeout(10_000) });
    const body = await response.text();
    if (response.status !== 200 || body !== 'owner traffic')
      return `expected a listed owner to exceed the one-byte cap; observed HTTP ${response.status} ${JSON.stringify(body)}`;
    const unauthorized = await fetch(`http://127.0.0.1:${port}/file`, { headers: { ...headers, authorization: 'Bearer emt_wrong' }, signal: AbortSignal.timeout(10_000) });
    if (unauthorized.status !== 401) return `expected unauthorized traffic to remain refused; observed HTTP ${unauthorized.status}`;
    return undefined;
  } catch (error) { return `expected an exempt listed owner and unchanged authentication; observed ${String(error)}`; }
  finally { host?.close(); child.kill('SIGTERM'); }
}

async function checkOldSettings(processes: RelaySceneProcesses, root: string): Promise<string | undefined> {
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(23));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const key = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const privateKeyDer = (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url');
  const expected = new Uint8Array([0, 1, 2, 127, 128, 255]);
  for (const mode of ['measure-only', 'free', 'old-small'] as const) {
    const { child, port } = await startChild(processes, join(root, `old-${mode}`), serverId, key, privateKeyDer, mode === 'measure-only' || mode === 'old-small' ? mode : undefined);
    let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
    try {
      host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${port}/host`, daemonKeys,
        hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_fixture',
        handleRequest: () => new Response(expected, { headers: { 'content-type': 'application/octet-stream' } }) });
      await waitHostReady(join(root, `old-${mode}`));
      const response = await fetch(`http://127.0.0.1:${port}/file`, { headers: {
        host: 'notes--alice.elanous.app', authorization: 'Bearer emt_fixture',
      }, signal: AbortSignal.timeout(10_000) });
      const actual = new Uint8Array(await response.arrayBuffer());
      if (mode === 'old-small') {
        if (response.status !== 429 || new TextDecoder().decode(actual) !== 'Traffic limited' || response.headers.has('retry-after'))
          return `expected the old one-byte settings file to keep its original 429 bytes; observed HTTP ${response.status} and ${JSON.stringify(new TextDecoder().decode(actual))}`;
        continue;
      }
      if (response.status !== 200 || !Buffer.from(actual).equals(Buffer.from(expected))) {
        return `expected unchanged binary response under ${mode}; observed HTTP ${response.status} and ${actual.length} bytes`;
      }
    } catch (error) {
      return `expected unchanged binary response under ${mode}; observed ${String(error)}`;
    } finally { host?.close(); child.kill('SIGTERM'); }
  }
  return undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-LIMIT-SLOWS-NOT-CUTS',
  title: 'An over-limit relay transfer continues without cutting the connection',
  async run(ctx) {
    const processes = new RelaySceneProcesses();
    const root = ctx.universeRoot;
    const cases: Array<{ name: string; run: () => Promise<string | undefined> }> = [
      { name: 'large-transfer', run: () => checkLargeTransfer(processes, root, (bytes, elapsedMs) => ctx.recorder.event('relay.transfer.progress', { bytes, elapsedMs })) },
      { name: 'localized-refusal', run: () => checkRefusedPages(processes, root) },
      { name: 'public-capacity-refusal', run: () => checkPacedPublicCapacity(processes, root) },
      { name: 'ignored-wait', run: () => checkIgnoredWait(processes, root, bytes => ctx.recorder.event('relay.waiting.peak', { bytes })) },
      { name: 'shared-restart', run: () => checkSharedRelayLimit(root, bytes => ctx.recorder.event('relay.shared.waiting.peak', { bytes }), processes) },
      { name: 'legacy-websocket', run: () => checkLegacyHost(processes, root) },
      { name: 'legacy-host-overrun', run: () => checkLegacyHost(processes, root, true, bytes => ctx.recorder.event('relay.legacy.waiting.peak', { bytes })) },
      { name: 'legacy-public', run: () => checkLegacyPublic(processes, root) },
      { name: 'listed-owner', run: () => checkListedOwner(processes, root) },
      { name: 'old-settings', run: () => checkOldSettings(processes, root) },
    ];
    const completed = new Map<string, string | undefined>();
    const all = Promise.all(cases.map(async item => {
      const started = Date.now();
      ctx.recorder.event('relay.case.start', { name: item.name });
      let result: string | undefined;
      try { result = await item.run(); }
      catch (error) { result = `${item.name}: ${String(error)}`; }
      completed.set(item.name, result);
      ctx.recorder.event('relay.case.finish', { name: item.name, elapsedMs: Date.now() - started, ok: result === undefined });
      return result;
    }));
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>(resolve => { deadlineTimer = setTimeout(() => resolve(undefined), 210_000); });
    const results = await Promise.race([all, deadline]);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (!results) {
      const unfinished = cases.filter(item => !completed.has(item.name)).map(item => item.name);
      await processes.close();
      await Promise.race([all, new Promise(resolve => setTimeout(resolve, 1000))]);
      const failures = [...completed.values()].filter((value): value is string => value !== undefined);
      return { ok: false, diff: `scene deadline: unfinished ${unfinished.join(', ')}${failures.length ? ` | ${failures.join(' | ')}` : ''}` };
    }
    await processes.close();
    const failures = results.filter((value): value is string => value !== undefined);
    return failures.length ? { ok: false, diff: failures.join(' | ') } : { ok: true };
  },
}];
