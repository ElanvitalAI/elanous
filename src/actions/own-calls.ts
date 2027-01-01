import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { request as requestHttps } from 'node:https';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { isIP } from 'node:net';
import { resolvePublicAddress } from '../browser-world/kr-docs-download.js';
import { deleteSecretAsync, getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';

const CALL_MS = 10_000; // not-policy: an unanswered service call ends after ten seconds
const LINE_BYTES = 4096; // not-policy: a bounded first line from an untrusted service

type Outside = {
  lookup: (hostname: string) => Promise<{ address: string; family: number }[]>;
  request: (call: { host: string; address: string; path: string; method: OwnCall['method']; body: string }, signal: AbortSignal) => Promise<{ status: number; firstLine: string }>;
};
let outsideForTest: Outside | undefined;
export function _setOwnCallOutsideForTest(outside?: Outside): void { outsideForTest = outside; }

export interface OwnCall {
  readonly host: string;
  readonly secretRef: string;
  readonly method: 'POST' | 'PUT' | 'PATCH';
  readonly values: Readonly<Record<string, string>>;
  readonly blanks?: readonly string[];
}

export interface NewOwnCall {
  readonly title: string;
  readonly address: string;
  readonly method: 'POST' | 'PUT' | 'PATCH';
  readonly values: Readonly<Record<string, string>>;
  readonly blanks: readonly string[];
}

/** Store the address only in the vault; the action file contains its name. */
export async function saveOwnCall(input: NewOwnCall, directory: string): Promise<string> {
  if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 128 || /[\r\n]/u.test(input.title)
    || typeof input.address !== 'string' || input.address.length > 8192 || !['POST', 'PUT', 'PATCH'].includes(input.method)
    || !input.values || typeof input.values !== 'object' || Array.isArray(input.values) || !Array.isArray(input.blanks)) throw new Error('invalid-action');
  const names = [...Object.keys(input.values), ...input.blanks];
  if (names.length > 50 || new Set(names).size !== names.length || names.some((name) => typeof name !== 'string' || !name || name.length > 128 || /[\r\n]/u.test(name))
    || Object.values(input.values).some((value) => typeof value !== 'string' || value.length > 8192)) throw new Error('invalid-action');
  const host = await validateOwnCallAddress(input.address, AbortSignal.timeout(CALL_MS)); // wait-reason: DNS must not hold action creation indefinitely
  const url = new URL(input.address);
  const secretParts = [...url.pathname.split('/'), ...url.searchParams.values()].filter(Boolean);
  if (secretParts.some((part) => [input.title, ...names].some((visible) => visible.includes(part)))) throw new Error('invalid-action');
  const id = `own-call-${randomUUID()}`, secretRef = `own-call.${randomUUID()}`;
  const title = input.title.trim();
  const action = { version: 'action@1', id, title: { ko: title, en: title }, kind: 'send-out', run: { call: { host, secretRef, method: input.method, values: input.values, blanks: input.blanks } } };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await setSecretAsync(secretRef, input.address);
  try { await writeFile(join(directory, `${id}.yaml`), stringify(action), { flag: 'wx', mode: 0o600 }); }
  catch { await deleteSecretAsync(secretRef); throw new Error('save-failed'); }
  return id;
}

/** The address is held by the vault; only its public host is carried with the action. */
export async function validateOwnCallAddress(address: string, signal: AbortSignal): Promise<string> {
  let url: URL;
  try { url = new URL(address); } catch { throw new Error('invalid-address'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('invalid-address');
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  await resolvePublicAddress(hostname, signal, outsideForTest?.lookup);
  return url.host;
}

export interface OwnCallRecord { readonly action: string; readonly runId?: string; readonly result: 'started' | 'answered' | 'timeout' | 'failed'; readonly status?: number; readonly firstLine?: string }

/** Read only the bounded record, never the vault address. */
export function lastOwnCallRecords(root: string): ReadonlyMap<string, OwnCallRecord> {
  const directory = join(root, 'action-call-records'), latest = new Map<string, { time: number; record: OwnCallRecord }>();
  if (!existsSync(directory)) return new Map();
  for (const name of readdirSync(directory)) {
    if (!/^[A-Za-z0-9_-]+\.json$/u.test(name)) continue;
    try {
      const path = join(directory, name), stat = statSync(path);
      if (stat.size > LINE_BYTES * 2) continue; // not-policy: reject oversized untrusted records
      const value = JSON.parse(readFileSync(path, 'utf8')) as OwnCallRecord;
      if (typeof value.action !== 'string' || !['started', 'answered', 'timeout', 'failed'].includes(value.result)) continue;
      if ((latest.get(value.action)?.time ?? -1) > stat.mtimeMs) continue;
      latest.set(value.action, { time: stat.mtimeMs, record: { action: value.action, runId: name.slice(0, -5), result: value.result, ...(typeof value.status === 'number' ? { status: value.status } : {}), ...(typeof value.firstLine === 'string' ? { firstLine: value.firstLine.slice(0, LINE_BYTES) } : {}) } });
    } catch { /* Ignore a record while another process is writing it. */ }
  }
  return new Map([...latest].map(([id, item]) => [id, item.record]));
}

/** One record is claimed before the side effect, so an interrupted run never sends twice. */
export async function recordApprovedOwnCall(root: string, runId: string, actionId: string, call: OwnCall): Promise<'answered' | 'timeout' | 'failed' | 'already-started'> {
  if (!/^[A-Za-z0-9_-]+$/u.test(runId)) return 'failed';
  const directory = join(root, 'action-call-records');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, `${runId}.json`);
  try { await writeFile(file, JSON.stringify({ action: actionId, result: 'started' }), { flag: 'wx', mode: 0o600 }); }
  catch { return 'already-started'; }
  try {
    const answer = await callOwnAddress(call, async () => true);
    await writeFile(file, JSON.stringify({ action: actionId, result: 'answered', ...answer }), { mode: 0o600 });
    return 'answered';
  } catch (error) {
    const reason = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'failed';
    await writeFile(file, JSON.stringify({ action: actionId, result: reason }), { mode: 0o600 });
    return reason;
  }
}

/** Called only from an approved action. No redirect is followed and DNS is pinned at connection. */
export async function callOwnAddress(call: OwnCall, approve: (host: string, valueNames: readonly string[]) => Promise<boolean>): Promise<{ status: number; firstLine: string }> {
  const snapshot: OwnCall = { host: call.host, secretRef: call.secretRef, method: call.method, values: { ...call.values } };
  if (!await approve(snapshot.host, Object.keys(snapshot.values))) throw new Error('approval-denied');
  const signal = AbortSignal.timeout(CALL_MS); // wait-reason: an unresponsive service must not keep an action running
  const address = await getSecretAsync(snapshot.secretRef);
  if (!address) throw new Error('address-unavailable');
  let url: URL;
  try { url = new URL(address); } catch { throw new Error('invalid-address'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.host !== snapshot.host) throw new Error('address-changed');
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const pinned = await resolvePublicAddress(hostname, signal, outsideForTest?.lookup);
  const body = JSON.stringify(snapshot.values);
  const clean = (line: string) => {
    const parts = [address, ...url.pathname.split('/'), ...url.searchParams.values(), ...Object.values(snapshot.values)].filter(Boolean);
    return parts.some((part) => line.includes(part)) ? '' : line;
  };
  if (outsideForTest) {
    const answer = await new Promise<{ status: number; firstLine: string }>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      outsideForTest!.request({ host: url.host, address: pinned, path: url.pathname + url.search, method: snapshot.method, body }, signal)
        .then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
    if (answer.status >= 300 && answer.status < 400) throw new Error('redirect-refused');
    return { status: answer.status, firstLine: clean(answer.firstLine.slice(0, LINE_BYTES).split(/\r|\n/u)[0] ?? '') };
  }
  return new Promise((resolve, reject) => {
    const req = requestHttps({ hostname: pinned, port: url.port, path: url.pathname + url.search,
      method: snapshot.method, headers: { host: url.host, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      servername: isIP(hostname) ? undefined : hostname, agent: false, signal }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.destroy(); reject(new Error('redirect-refused')); return; }
      const chunks: Buffer[] = []; let size = 0, finished = false;
      const done = () => {
        if (finished) return; finished = true;
        const line = Buffer.concat(chunks).toString('utf8').split(/\r|\n/u)[0] ?? '';
        resolve({ status, firstLine: clean(line) });
        res.destroy();
      };
      res.on('data', (chunk: Buffer) => {
        const left = LINE_BYTES - size;
        if (left > 0) { const take = chunk.subarray(0, left); chunks.push(take); size += take.length; }
        if (chunk.includes(10) || chunk.includes(13) || size >= LINE_BYTES) done();
      });
      res.on('end', done); res.on('error', reject);
    });
    req.on('error', reject); req.end(body);
  });
}

/** Standalone outbound executor. The caller must supply a persisted approval and current definition. */
import { lookup } from 'node:dns/promises';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { BlockList } from 'node:net';

export interface DirectOwnCall {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Header values read only at execution time. References, not values, belong in approvals. */
  readonly secretHeaders?: Readonly<Record<string, string>>;
  readonly body?: string;
}
export interface OwnCallDeps {
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  readonly readSecret?: (ref: string) => Promise<string | undefined>;
  /** Trusted dependency injection for tests; production must use the default HTTPS request. */
  readonly request?: typeof httpsRequest;
}
export type OwnCallResult = { readonly ok: true; readonly status: number; readonly firstLine: string } | { readonly ok: false; readonly error: 'changed' | 'invalid' | 'address' | 'secret' | 'redirect' | 'timeout' | 'failed' };

const blocked = new BlockList();
for (const [ip, bits] of [['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',4], ['240.0.0.0',4]] as const) blocked.addSubnet(ip, bits, 'ipv4');
// Only globally routed unicast IPv6; deny transition and special-purpose ranges as well.
for (const [ip, bits] of [['2001::',23], ['2001:db8::',32], ['2002::',16], ['3fff::',20]] as const) blocked.addSubnet(ip, bits, 'ipv6');
export function isPublicOwnCallAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family !== 6 || ip.includes('%')) return false;
  // Reject IPv4 mapped and all non-global IPv6, including NAT64 and local addresses.
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return first >= 0x2000 && first <= 0x3fff && !blocked.check(ip, 'ipv6');
}

function canonical(call: DirectOwnCall): string | null {
  if (!call || typeof call.url !== 'string' || typeof call.method !== 'string' || (call.body !== undefined && typeof call.body !== 'string')) return null;
  if (Object.keys(call).some(k => !['url','method','headers','secretHeaders','body'].includes(k))) return null;
  const entries = (v: unknown): [string, string][] | null => {
    if (v === undefined) return [];
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const pairs = Object.entries(v);
    if (pairs.some(([k, value]) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k) || typeof value !== 'string' || /[\r\n]/.test(value))) return null;
    return (pairs as [string, string][]).sort(([a], [b]) => a.localeCompare(b));
  };
  const headers = entries(call.headers), secrets = entries(call.secretHeaders);
  if (!headers || !secrets || !/^[A-Z]+$/.test(call.method)) return null;
  const names = [...headers, ...secrets].map(([k]) => k.toLowerCase());
  if (new Set(names).size !== names.length || names.some(k => ['host', 'connection', 'content-length', 'transfer-encoding', 'proxy-authorization'].includes(k))) return null;
  return JSON.stringify([call.url, call.method, headers, secrets, call.body ?? null]);
}

/** Approvals must originate from a trusted approval store, never the request being executed. */
export async function executeOwnCall(approved: DirectOwnCall, current: DirectOwnCall, deps: OwnCallDeps = {}): Promise<OwnCallResult> {
  const a = canonical(approved), c = canonical(current);
  if (!a || !c) return { ok: false, error: 'invalid' };
  if (a !== c) return { ok: false, error: 'changed' };
  let url: URL;
  try { url = new URL(current.url); } catch { return { ok: false, error: 'invalid' }; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) return { ok: false, error: 'invalid' };
  // Snapshot before any await so a caller cannot mutate the approved request during DNS or vault access.
  const method = current.method, body = current.body, headers = { ...current.headers }, secretHeaders = { ...current.secretHeaders };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let req: ReturnType<typeof httpsRequest> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  // Bound DNS, secret lookup and request time so an approval cannot hang indefinitely.
  const timeout = new Promise<OwnCallResult>(resolve => { timer = setTimeout(() => { expired = true; req?.destroy(); resolve({ ok: false, error: 'timeout' }); }, 10_000); });
  const work = async (): Promise<OwnCallResult> => {
    let addresses: readonly string[];
    try { addresses = isIP(host) ? [host] : await (deps.resolve ?? (async h => (await lookup(h, { all: true })).map(x => x.address)))(host); }
    catch { return { ok: false, error: 'address' }; }
    if (expired) return { ok: false, error: 'timeout' };
    if (!addresses.length || addresses.some(ip => !isPublicOwnCallAddress(ip))) return { ok: false, error: 'address' };
    const pinned = addresses[0]!;
    for (const [name, ref] of Object.entries(secretHeaders)) {
      let value: string | undefined;
      try { value = await deps.readSecret?.(ref); } catch { return { ok: false, error: 'secret' }; }
      if (expired) return { ok: false, error: 'timeout' };
      if (typeof value !== 'string' || /[\r\n]/.test(value)) return { ok: false, error: 'secret' };
      headers[name] = value;
    }
    const privateParts = [current.url, ...url.pathname.split('/'), ...url.searchParams.values(), ...Object.values(headers), body ?? ''].filter(Boolean);
    return await new Promise<OwnCallResult>(resolve => {
      try {
        const options: RequestOptions = { protocol: 'https:', hostname: host, port: url.port || undefined, path: url.pathname + url.search, method, headers, agent: false,
          lookup: (_hostname, _options, callback) => callback(null, pinned, isIP(pinned) as 4 | 6) };
        req = (deps.request ?? httpsRequest)(options, res => {
          const status = res.statusCode ?? 0;
          let firstLine = '', settled = false, lineDone = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (status >= 300 && status < 400) resolve({ ok: false, error: 'redirect' });
            else if (status < 100) resolve({ ok: false, error: 'failed' });
            else resolve({ ok: true, status, firstLine: privateParts.some(part => firstLine.includes(part)) ? '' : firstLine });
          };
          if (typeof res.on === 'function') {
            res.setEncoding?.('utf8');
            res.on('data', chunk => {
              if (lineDone || firstLine.length >= LINE_BYTES) return;
              firstLine += String(chunk);
              const newline = firstLine.search(/[\r\n]/u);
              if (newline >= 0) { firstLine = firstLine.slice(0, newline); lineDone = true; }
              else if (firstLine.length > 4096) firstLine = firstLine.slice(0, 4096);
            });
            res.on('end', finish);
            res.on('error', () => { if (!settled) { settled = true; resolve({ ok: false, error: 'failed' }); } });
            res.resume();
          } else {
            res.resume();
            finish();
          }
        });
        req.on('error', () => resolve({ ok: false, error: expired ? 'timeout' : 'failed' }));
        req.end(body);
      } catch { resolve({ ok: false, error: 'failed' }); }
    });
  };
  try { return await Promise.race([work(), timeout]); } finally { if (timer) clearTimeout(timer); }
}
