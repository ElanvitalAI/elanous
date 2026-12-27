// Two real relays and a real synthetic member server exercise monthly pacing.
import { createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Database } from 'bun:sqlite';
import { generateDaemonKeyPair, serverIdFromPublicKey } from '../../../relay/channel.js';
import { connectRelayHost, type RelayHostConnection } from '../../../relay/host-connector.js';
import { RelaySceneProcesses } from './relay-scene-processes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

type Identity = { name: string; relay: string; user: string; serverId: string; publicKey: string; privateKey: string; seed: number };
type Member = { memberId: string; token: string };
const monthStart = Date.UTC(2026, 11, 29, 3);
const monthCap = 12_000;
const settings = { free: { memberBytesPerMinute: 1_000_000, connectionBytesPerMinute: 1_000_000,
  monthBytes: monthCap, slowBytesPerSecond: 2048, slowBurstBytes: 8192, slowDayBytes: 3000, slowestBytesPerSecond: 205 } };

function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
function setClock(root: string, value: number): void {
  const next = join(root, 'clock-next.txt');
  writeFileSync(next, String(value), { mode: 0o600 });
  renameSync(next, join(root, 'clock.txt'));
}
function clock(root: string): number { return Number(readFileSync(join(root, 'clock.txt'), 'utf8')); }

async function until(predicate: () => boolean, message: string, timeout = 8000, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timeout;
  // Child startup, real network delivery, and asynchronous report flush need time to complete.
  while (!signal?.aborted && !predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  if (signal?.aborted) throw new Error('monthly relay scene stopped');
  if (!predicate()) throw new Error(message);
}

async function startChild(processes: RelaySceneProcesses, root: string, script: string, args: string[], extraEnv: Record<string, string> = {}): Promise<{ child: ChildProcess; port: number }> {
  const env: Record<string, string | undefined> = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_EXTRA_CA_CERTS: join(root, 'cert.pem'), ...extraEnv };
  delete env.ELANOUS_CONFIG_DIR;
  const child = processes.child(spawn(process.execPath, [join(import.meta.dir, script), root, ...args], { env: env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'] }));
  if (!child.stdout || !child.stderr) throw new Error('fixture child streams unavailable');
  let errors = '';
  child.stderr.on('data', part => { errors = (errors + String(part)).slice(-4000); });
  const lines = createInterface({ input: child.stdout });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`fixture startup timeout: ${errors}`)), 15_000);
      lines.once('line', line => { clearTimeout(timer); const value = Number(line); if (Number.isInteger(value) && value > 0 && value < 65536) resolve(value); else reject(new Error(`invalid fixture port: ${line}`)); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`fixture exited ${code}: ${errors.split('\n').filter(line => /error|^\s+at /i.test(line)).slice(0, 4).join(' ') || errors}`)); });
    });
    return { child, port };
  } finally { lines.close(); }
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  await Promise.race([stopped, new Promise<void>(resolve => setTimeout(resolve, 3000))]);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await stopped; }
}

// The relay and the member server write while the scene looks: wait for them instead of failing.
function openForReading(path: string): Database {
  const db = new Database(path, { readonly: true });
  db.exec('PRAGMA busy_timeout = 3000');
  return db;
}
function localTotal(root: string, relayId: string, memberId: string): number {
  const db = openForReading(join(root, `${relayId}.sqlite`));
  try {
    const row = db.query('SELECT COALESCE(SUM(ingress_bytes + egress_bytes), 0) AS bytes FROM relay_traffic_minute WHERE member_id = ?').get(memberId) as { bytes: number };
    return row.bytes;
  } finally { db.close(); }
}
function slowDay(root: string, relayId: string, memberId: string): number {
  const db = openForReading(join(root, `${relayId}.sqlite`));
  try {
    const day = Math.floor((clock(root) + 9 * 60 * 60_000) / 86_400_000);
    return (db.query('SELECT bytes FROM relay_traffic_slow_day WHERE member_id = ? AND day = ?').get(memberId, day) as { bytes: number } | null)?.bytes ?? 0;
  } finally { db.close(); }
}
function serverTotal(root: string, memberId: string): number {
  const db = openForReading(join(root, 'members.sqlite'));
  try { return (db.query("SELECT bytes FROM member_relay_usage_month WHERE member_id = ? AND month = '2026-12'").get(memberId) as { bytes: number } | null)?.bytes ?? 0; }
  finally { db.close(); }
}
function pendingCount(root: string, relayId: string, memberId: string): number {
  const db = openForReading(join(root, `${relayId}.sqlite`));
  try { return (db.query('SELECT COUNT(*) AS count FROM relay_usage_outbox WHERE member_id = ?').get(memberId) as { count: number }).count; }
  finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-MONTH-LIMIT-SLOWS',
  title: 'Monthly relay usage slows without closing a member connection',
  async run(ctx) {
    const processes = new RelaySceneProcesses();
    const root = join(ctx.universeRoot, 'relay-month');
    const hosts = new Map<string, RelayHostConnection>();
    const notices = new Map<string, string[]>();
    const slowEnds = new Map<string, string>();
    let memberChild: ChildProcess | undefined;
    let relayA: ChildProcess | undefined;
    let relayB: ChildProcess | undefined;
    const wait = (predicate: () => boolean, message: string, timeout?: number) => until(predicate, message, timeout, processes.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<null>(done => { timer = setTimeout(() => done(null), 110_000); });
    const work: Promise<SimWorldScenarioOutcome> = (async () => { try {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const cert = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:TRUE',
        '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { stdio: 'ignore', timeout: 10_000 });
      check(cert.status === 0, 'synthetic TLS certificate generation failed');
      writeFileSync(join(root, 'report-credential'), 'eru_' + 'a'.repeat(40), { mode: 0o600 });
      setClock(root, monthStart);
      writeFileSync(join(root, 'a-settings.json'), JSON.stringify(settings), { mode: 0o600 });
      writeFileSync(join(root, 'b-settings.json'), JSON.stringify(settings), { mode: 0o600 });
      const definitions = [
        { name: 'free-a', relay: 'a', user: 'alice', seed: 21 },
        { name: 'free-b', relay: 'b', user: 'betty', seed: 22 },
        { name: 'paid', relay: 'a', user: 'carol', seed: 23 },
        { name: 'owner', relay: 'a', user: 'donna', seed: 24 },
      ];
      const identities: Identity[] = [];
      for (const definition of definitions) {
        const daemon = await generateDaemonKeyPair(new Uint8Array(32).fill(definition.seed));
        const signing = generateKeyPairSync('ed25519');
        identities.push({ ...definition, serverId: serverIdFromPublicKey(daemon.publicKey),
          publicKey: (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url'),
          privateKey: (signing.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64url') });
      }
      writeFileSync(join(root, 'identities.json'), JSON.stringify(identities), { mode: 0o600 });
      const member = await startChild(processes, root, 'relay-month-member-server.ts', []);
      memberChild = member.child;
      const members = JSON.parse(readFileSync(join(root, 'members.json'), 'utf8')) as Record<string, Member>;
      const first = await startChild(processes, root, 'relay-month-relay-server.ts', ['a', String(member.port)]);
      relayA = first.child;
      const second = await startChild(processes, root, 'relay-month-relay-server.ts', ['b', String(member.port)]);
      relayB = second.child;
      const ports = new Map([['a', first.port], ['b', second.port]]);
      const connect = async (identity: Identity) => {
        const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(identity.seed));
        const hostSigningKey = createPrivateKey({ key: Buffer.from(identity.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
        const connection = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${ports.get(identity.relay)}/host`, daemonKeys, hostSigningKey,
          getMemberToken: () => members[identity.name]!.token,
          ...(identity.name === 'free-a' ? { webSocketFactory: (url: string, protocols?: string[]) => {
            const socket = new WebSocket(url, protocols);
            const send = socket.send.bind(socket);
            socket.send = ((data: Parameters<WebSocket['send']>[0]) => {
              if (typeof data === 'string') {
                const value: unknown = JSON.parse(data);
                if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'auth') {
                  send(JSON.stringify({ ...value, monthLimit: 'unlimited' }));
                  return;
                }
              }
              send(data);
            }) as typeof socket.send;
            return socket;
          } } : {}),
          onTrafficState: value => { const list = notices.get(identity.name) ?? []; list.push(value.state); notices.set(identity.name, list); if (value.state === 'slow') slowEnds.set(identity.name, value.endsAt); },
          handleRequest: request => {
            const url = new URL(request.url);
            const requested = Number(url.searchParams.get('bytes') ?? 16_000);
            const bytes = url.pathname === '/file' && Number.isSafeInteger(requested) && requested >= 1 && requested <= 64_000 ? requested : 180;
            return new Response(new Uint8Array(bytes).fill(65), { headers: { 'content-type': 'application/octet-stream' } });
          },
        });
        hosts.set(identity.name, connection);
      };
      await Promise.all(identities.map(connect));
      await wait(() => existsSync(join(root, 'a-hosts-ready')) && existsSync(join(root, 'b-hosts-ready')), 'synthetic hosts did not become ready');
      const request = async (identity: Identity, path: string, extra: Record<string, string> = {}) => {
        const response = await fetch(`http://127.0.0.1:${ports.get(identity.relay)}${path}`, { headers: {
          host: `notes--${identity.user}.elanous.app`, authorization: `Bearer ${members[identity.name]!.token}`, ...extra,
        }, signal: AbortSignal.any([processes.signal, AbortSignal.timeout(15_000)]) });
        return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
      };
      const a = identities.find(item => item.name === 'free-a')!;
      const b = identities.find(item => item.name === 'free-b')!;
      const paid = identities.find(item => item.name === 'paid')!;
      const owner = identities.find(item => item.name === 'owner')!;
      const freeId = members[a.name]!.memberId;
      // Carry real requests until the persisted near threshold is reached.
      for (let i = 0; i < 40 && !(notices.get(a.name) ?? []).includes('near'); i++) {
        const reply = await request(a, '/message');
        check(reply.status === 200 && reply.body.byteLength === 180, 'free member request failed before the near notice');
        if (localTotal(root, 'a', freeId) >= monthCap * 0.8) {
          setClock(root, clock(root) + 60_000);
          await wait(() => (notices.get(a.name) ?? []).includes('near'), 'coordinated near notice did not arrive', 5000);
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      check((notices.get(a.name) ?? []).filter(value => value === 'near').length === 1, 'near notice was not delivered');
      check(localTotal(root, 'a', freeId) < monthCap, 'fixture crossed the limit before testing near restart');
      hosts.get(a.name)?.close(); hosts.get(paid.name)?.close(); hosts.get(owner.name)?.close();
      check(relayA, 'first relay process is missing');
      await stopChild(relayA);
      rmSync(join(root, 'a-hosts-ready'), { force: true });
      const nearRestart = await startChild(processes, root, 'relay-month-relay-server.ts', ['a', String(member.port)]);
      relayA = nearRestart.child; ports.set('a', nearRestart.port);
      await Promise.all([a, paid, owner].map(connect));
      await wait(() => existsSync(join(root, 'a-hosts-ready')), 'hosts did not reconnect in the near state');
      check((await request(a, '/message')).status === 200, 'near-state request failed after restart');
      check(localTotal(root, 'a', freeId) < monthCap, 'near-state restart fixture crossed the monthly limit');
      check((notices.get(a.name) ?? []).filter(value => value === 'near').length === 1, 'near notice repeated while still near after restart');
      // Continue real requests until the free member reaches the monthly amount.
      for (let i = 0; i < 40 && localTotal(root, 'a', freeId) < monthCap; i++) {
        const reply = await request(a, '/message');
        check(reply.status === 200 && reply.body.byteLength === 180, 'free member request failed while reaching month limit');
      }
      check(localTotal(root, 'a', freeId) >= monthCap, 'real relay did not record the monthly threshold');
      await wait(() => (notices.get(a.name) ?? []).includes('slow'), 'slow state did not reach the host');
      check(slowEnds.get(a.name) === '2026-12-31T15:00:00.000Z', 'slow notice did not give the correct end time');
      check((notices.get(a.name) ?? []).filter(value => value === 'near').length === 1, 'near state was not delivered once');
      let finished = false;
      const file = request(a, '/file').then(result => { finished = true; return result; });
      await new Promise(resolve => setTimeout(resolve, 350));
      check(!finished, 'file was not paced after the month limit');
      const short = await request(a, '/message');
      check(short.status === 200 && short.body.byteLength === 180, 'short message did not complete during the file');
      // Advance the simulated refill clock until the waiting file can finish.
      for (let i = 0; i < 12 && !finished; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      const fileResult = await file;
      check(fileResult.status === 200 && fileResult.body.byteLength === 16_000, 'slow file did not arrive intact');
      check(slowDay(root, 'a', freeId) > settings.free.slowDayBytes, 'slow-day usage was not persisted');
      check(hosts.get(a.name)?.readyState === WebSocket.OPEN, 'slow transfer closed the host');

      let dailyDone = false;
      const dailyFile = request(a, '/file?bytes=64000').then(value => { dailyDone = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 600));
      check(!dailyDone, 'daily slowest transfer did not wait');
      const dailyBefore = slowDay(root, 'a', freeId);
      // Observe ten simulated seconds at the daily slowest rate.
      for (let i = 0; i < 10; i++) {
        setClock(root, clock(root) + 1000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check(slowDay(root, 'a', freeId) - dailyBefore < 12_000, 'daily slowest rate did not apply');
      // Refill the slowest bucket until the real file transfer finishes.
      for (let i = 0; i < 20 && !dailyDone; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check((await dailyFile).body.byteLength === 64_000, 'daily slowest transfer did not finish');
      const controlSocket = new WebSocket(`ws://127.0.0.1:${ports.get('a')}/client?serverId=${a.serverId}`, [members[a.name]!.token]);
      const controls: Array<{ type?: unknown; status?: unknown; requestId?: unknown }> = [];
      controlSocket.addEventListener('message', event => {
        if (typeof event.data === 'string') controls.push(JSON.parse(event.data) as { type?: unknown; status?: unknown; requestId?: unknown });
      });
      try {
        await wait(() => controls.some(value => value.type === 'connected'), 'control probe did not connect');
        controlSocket.send(new Uint8Array(10_000));
        await wait(() => controls.some(value => value.type === 'traffic-wait'), 'control probe did not enter a data wait');
        const requestId = randomUUID();
        controlSocket.send(JSON.stringify({ type: 'client-frame-credit', requestId, bytes: 1 }));
        await wait(() => controls.some(value => value.type === 'client-frame-credit-result' && value.requestId === requestId),
          'control message was held behind waiting data', 2000);
        check(controlSocket.readyState === WebSocket.OPEN, 'waiting data closed the control connection');
      } finally { controlSocket.close(); }
      setClock(root, clock(root) + 60_000);

      // Fresh traffic on both relays produces independent reports for the same member.
      const other = await request(b, '/message');
      check(other.status === 200, 'second relay failed');
      // Reporter sends are asynchronous and limited to one per simulated minute.
      for (let i = 0; i < 40 && serverTotal(root, freeId) < localTotal(root, 'a', freeId) + localTotal(root, 'b', freeId); i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      check(serverTotal(root, freeId) >= localTotal(root, 'a', freeId) + localTotal(root, 'b', freeId), 'member server did not combine both relays');
      // Give the second relay a fresh acknowledged total and a frame to recheck it.
      for (let i = 0; i < 4 && !(notices.get(b.name) ?? []).includes('slow'); i++) {
        check((await request(b, '/message')).status === 200, 'second relay stopped serving the shared member');
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
      check((notices.get(b.name) ?? []).includes('slow') && hosts.get(b.name)?.readyState === WebSocket.OPEN,
        'the second relay did not apply the shared monthly total');
      // Wait for both outboxes to be acknowledged before measuring duplicate delivery.
      for (let i = 0; i < 40 && (pendingCount(root, 'a', freeId) || pendingCount(root, 'b', freeId)); i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      check(pendingCount(root, 'a', freeId) === 0 && pendingCount(root, 'b', freeId) === 0, 'relay reports were not acknowledged');
      const memberDb = openForReading(join(root, 'members.sqlite'));
      let report: { relayId: string; memberId: string; month: string; sequence: number; bytes: number };
      try { report = memberDb.query('SELECT relay_id AS relayId, member_id AS memberId, month, sequence, bytes FROM member_relay_usage_report WHERE member_id = ? LIMIT 1').get(freeId) as typeof report; }
      finally { memberDb.close(); }
      check(!!report, 'no delivered report was available for retry');
      const before = serverTotal(root, freeId);
      const duplicate = await fetch(`https://127.0.0.1:${member.port}/v1/internal/relay-usage`, { method: 'POST',
        headers: { authorization: `Bearer ${readFileSync(join(root, 'report-credential'), 'utf8')}`, 'content-type': 'application/json' },
        body: JSON.stringify(report), tls: { ca: readFileSync(join(root, 'cert.pem')) } } as RequestInit);
      check(duplicate.status === 200 && serverTotal(root, freeId) === before, 'duplicate report changed the member total');

      // Keep an already authenticated transfer moving while the member process is unavailable.
      setClock(root, clock(root) + 60_000);
      const underway = await fetch(`http://127.0.0.1:${ports.get('a')}/file?bytes=64000`, { headers: {
        host: `notes--${a.user}.elanous.app`, authorization: `Bearer ${members[a.name]!.token}`,
      }, signal: AbortSignal.any([processes.signal, AbortSignal.timeout(15_000)]) });
      check(underway.status === 200, 'outage fixture did not begin a transfer');
      check(memberChild, 'member process is missing');
      await stopChild(memberChild);
      let outageDone = false;
      const outageBody = underway.arrayBuffer().then(value => { outageDone = true; return value; });
      // Refill the bucket while the member server is stopped and the stream remains open.
      for (let i = 0; i < 20 && !outageDone; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check((await outageBody).byteLength === 64_000, 'member outage blocked an existing transfer');
      check(pendingCount(root, 'a', freeId) > 0, 'outage did not retain the unsent report');
      const memberRestart = await startChild(processes, root, 'relay-month-member-server.ts', [String(member.port)]);
      memberChild = memberRestart.child;
      // Allow durable reports from the outage to be retried and acknowledged.
      for (let i = 0; i < 40 && serverTotal(root, freeId) < localTotal(root, 'a', freeId) + localTotal(root, 'b', freeId); i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      check(serverTotal(root, freeId) >= localTotal(root, 'a', freeId) + localTotal(root, 'b', freeId), 'outage reports did not arrive after recovery');

      const retainedMonth = localTotal(root, 'a', freeId);
      const retainedDay = slowDay(root, 'a', freeId);
      const slowBefore = (notices.get(a.name) ?? []).filter(value => value === 'slow').length;
      hosts.get(a.name)?.close(); hosts.get(paid.name)?.close(); hosts.get(owner.name)?.close();
      check(relayA, 'first relay process is missing');
      await stopChild(relayA);
      rmSync(join(root, 'a-hosts-ready'), { force: true });
      const restarted = await startChild(processes, root, 'relay-month-relay-server.ts', ['a', String(member.port)]);
      relayA = restarted.child; ports.set('a', restarted.port);
      await Promise.all([a, paid, owner].map(connect));
      await wait(() => existsSync(join(root, 'a-hosts-ready')), 'hosts did not reconnect after relay restart');
      await wait(() => (notices.get(a.name) ?? []).filter(value => value === 'slow').length > slowBefore,
        'a computer that connects in the slow state was not told so', 3000);
      check(localTotal(root, 'a', freeId) >= retainedMonth && slowDay(root, 'a', freeId) >= retainedDay, 'restart lost monthly or daily usage');
      setClock(root, clock(root) + 120_000);
      await request(a, '/message');
      check((notices.get(a.name) ?? []).filter(value => value === 'near').length === 1, 'near notice repeated after relay restart');
      let restartDone = false;
      const restartFile = request(a, '/file?bytes=64000').then(value => { restartDone = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 600));
      check(!restartDone, 'restart forgot the slowest daily state');
      const restartBefore = slowDay(root, 'a', freeId);
      // Measure the same simulated interval after restarting the relay.
      for (let i = 0; i < 10; i++) {
        setClock(root, clock(root) + 1000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check(slowDay(root, 'a', freeId) - restartBefore < 12_000, 'restart did not retain the slowest daily rate');
      // Refill after the measurement so the restart transfer can finish.
      for (let i = 0; i < 20 && !restartDone; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check((await restartFile).body.byteLength === 64_000, 'restart slow transfer did not finish');

      // Paid and the statically listed owner exceed the same threshold without monthly pacing.
      // Exercise both exempt members with real transfers beyond the free amount.
      for (const identity of [paid, owner]) {
        const result = await request(identity, '/file');
        check(result.status === 200 && result.body.byteLength === 16_000, `${identity.name} was slowed or refused`);
        check(localTotal(root, 'a', members[identity.name]!.memberId) >= monthCap, `${identity.name} did not exceed the amount`);
      }

      // A real SQLite writer lock makes relay ledger writes fail until it is released.
      const ownerBeforeLock = localTotal(root, 'a', members.owner!.memberId);
      const paidBeforeLock = localTotal(root, 'a', members.paid!.memberId);
      const locked = new Database(join(root, 'a.sqlite'));
      try {
        locked.exec('BEGIN IMMEDIATE');
        const started = Date.now();
        const responses = await Promise.all([request(owner, '/message'), request(paid, '/message')]);
        check(responses.every(response => response.status === 200), 'ledger failure blocked an exempt member');
        check(Date.now() - started < 2500, 'ledger failure stalled unrelated traffic');
      } finally { locked.exec('ROLLBACK'); locked.close(); }
      await wait(() => {
        try {
          return localTotal(root, 'a', members.owner!.memberId) > ownerBeforeLock + 180 &&
            localTotal(root, 'a', members.paid!.memberId) > paidBeforeLock + 180;
        } catch { return false; }
      }, 'deferred usage was not written after ledger recovery');
      check((await request(owner, '/message')).status === 200, 'traffic did not recover after the ledger lock');
      check((await request(paid, '/message')).status === 200, 'paid traffic did not recover after the ledger lock');

      // A member server from before the tier field: nobody is known to be paid.
      check(memberChild, 'member process is missing');
      await stopChild(memberChild);
      const oldMember = await startChild(processes, root, 'relay-month-member-server.ts', [String(member.port)], { RELAY_SCENE_NO_TIER_FIELD: '1' });
      memberChild = oldMember.child;
      hosts.get(paid.name)?.close(); hosts.get(owner.name)?.close();
      await wait(() => !existsSync(join(root, 'a-hosts-ready')), 'old-server hosts did not disconnect');
      await Promise.all([paid, owner].map(connect));
      await wait(() => existsSync(join(root, 'a-hosts-ready')), 'old-server hosts did not reconnect');
      let oldPaidDone = false;
      const oldPaid = request(paid, '/file').then(value => { oldPaidDone = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 350));
      check(!oldPaidDone, 'old member server did not default its missing tier to free');
      check((await request(owner, '/file')).status === 200, 'old member server removed the owner exemption');
      // Refill the free bucket so the old-server compatibility transfer finishes.
      for (let i = 0; i < 12 && !oldPaidDone; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check((await oldPaid).status === 200, 'old-server free transfer did not finish');
      await stopChild(memberChild);
      const currentMember = await startChild(processes, root, 'relay-month-member-server.ts', [String(member.port)]);
      memberChild = currentMember.child;

      // A plan change is picked up by the next verified host handshake, without resetting usage.
      rmSync(join(root, 'plan-ready'), { force: true });
      memberChild.stdin?.write('paid-free\n');
      await wait(() => existsSync(join(root, 'plan-ready')) && readFileSync(join(root, 'plan-ready'), 'utf8') === 'free', 'free plan change was not applied');
      hosts.get(paid.name)?.close();
      await wait(() => !existsSync(join(root, 'a-hosts-ready')), 'paid host did not disconnect for plan check');
      await connect(paid);
      await wait(() => existsSync(join(root, 'a-hosts-ready')), 'paid host did not reconnect for plan check');
      let changedDone = false;
      const changed = request(paid, '/file').then(value => { changedDone = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 350));
      check(!changedDone, 'free plan did not take effect on the next check');
      // Refill after proving that the plan change entered the slow state.
      for (let i = 0; i < 12 && !changedDone; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check((await changed).status === 200, 'changed-plan transfer did not finish');
      memberChild.stdin?.write('paid-basic\n');
      await wait(() => readFileSync(join(root, 'plan-ready'), 'utf8') === 'basic', 'paid plan was not restored');
      hosts.get(paid.name)?.close();
      await wait(() => !existsSync(join(root, 'a-hosts-ready')), 'paid host did not disconnect for restored plan');
      await connect(paid);
      await wait(() => existsSync(join(root, 'a-hosts-ready')), 'paid host did not reconnect for restored plan');
      check((await request(paid, '/file')).status === 200, 'paid plan did not take effect on the next check');

      setClock(root, Date.UTC(2026, 11, 29, 15));
      let nextDone = false;
      const nextDay = request(a, '/file?bytes=64000').then(value => { nextDone = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 600));
      const dayBefore = slowDay(root, 'a', freeId);
      setClock(root, clock(root) + 3000);
      await new Promise(resolve => setTimeout(resolve, 600));
      check(slowDay(root, 'a', freeId) > dayBefore, 'normal slow rate did not resume on the next Korean day');
      // Refill after measuring the next day's higher rate.
      for (let i = 0; i < 20 && !nextDone; i++) {
        setClock(root, clock(root) + 60_000);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      check((await nextDay).status === 200, 'next-day slow transfer failed');
      setClock(root, Date.UTC(2026, 11, 31, 14, 59, 59));
      let atLastSecond = false;
      const lastSecond = request(a, '/file').then(value => { atLastSecond = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 350));
      check(!atLastSecond, 'the last second of the month was already fast');
      setClock(root, Date.UTC(2026, 11, 31, 15));
      const afterRollover = await lastSecond;
      check(afterRollover.status === 200 && afterRollover.body.byteLength === 16_000, 'same connection did not become fast at Seoul midnight');
      check(hosts.get(a.name)?.readyState === WebSocket.OPEN, 'month rollover closed the host');

      // The old settings shape retains the pre-month behavior even after a large transfer.
      hosts.get(b.name)?.close();
      check(relayB, 'second relay process is missing');
      await stopChild(relayB);
      rmSync(join(root, 'b-hosts-ready'), { force: true });
      writeFileSync(join(root, 'b-settings.json'), JSON.stringify({ free: { memberBytesPerMinute: 1_000_000, connectionBytesPerMinute: 1_000_000 } }), { mode: 0o600 });
      const oldSettings = await startChild(processes, root, 'relay-month-relay-server.ts', ['b', String(member.port)]);
      relayB = oldSettings.child; ports.set('b', oldSettings.port);
      await connect(b);
      await wait(() => existsSync(join(root, 'b-hosts-ready')), 'old-settings host did not reconnect');
      const oldStarted = Date.now();
      const oldResult = await request(b, '/file?bytes=64000');
      check(oldResult.status === 200 && oldResult.body.byteLength === 64_000 && Date.now() - oldStarted < 5000, 'old settings unexpectedly enabled the month limit');
      ctx.recorder.event('relay.month.complete', { restart: true, relays: 2 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      for (const host of hosts.values()) host.close();
      await processes.close();
    } })();
    const result = await Promise.race([work, limit]);
    if (timer) clearTimeout(timer);
    if (result) return result;
    await processes.close();
    return { ok: false, diff: 'monthly relay scene exceeded its time limit' };
  },
}];
