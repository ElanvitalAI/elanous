// HQ-ACP-RELAY — what HQ's fleet conductor knows about its own relay: the URL the running `eln brain relay serve` advertised
// (<state>/brain-relay/url · written at start, removed at stop) ⊕ the first enabled backend of mix.yaml hq_relay.order.
// No literal host or address anywhere: the serving process writes what it listens on. 🔗 내부 문서 `WORKER-UNIFY` §20.
import { closeSync, fstatSync, openSync, readFileSync, statSync, readSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RelayPinFacts } from '../../kit/fleet-conductor/graph-nodes.js';
import { loadRelayPolicy, parseHqRelayRef, relayBrainFor, relayFreeSlots, relayHealth, spotKeyOpens, type RelayPolicy } from './policy.js';

/** The relay token on HQ: the env (a supervisor that injects it) or the secret store item `brain-relay`. Never printed. */
export async function hqRelayToken(): Promise<string | null> {
  const env = process.env.ELANOUS_BRAIN_RELAY_TOKEN?.trim();
  if (env) return env;
  try {
    const secrets = await import('../../nexus/config/secrets/index.js');
    secrets.selectBackendFromConfig();
    for (const id of ['brain-relay', 'ELANOUS_BRAIN_RELAY_TOKEN']) {
      const v = await secrets.getSecretAsync(id);
      if (v?.trim()) return v.trim();
    }
  } catch { /* store unreadable */ }
  return null;
}

const RELAY_URL_RE = /^https?:\/\/[A-Za-z0-9.:\[\]-]+\/?$/;

export function relayUrlFile(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { elanousStateDir } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  return join(elanousStateDir(), 'brain-relay', 'url');
}

/** line 1 = the URL · line 2 = the serving pid (a relay that died without its stop hook leaves a file whose pid is gone) */
export function writeRelayUrl(url: string, path = relayUrlFile(), pid = process.pid, start?: import('./resident.js').RelayStart): void {
  mkdirSync(join(path, '..'), { recursive: true });
  // Keep the two-line fleet contract. The guardian also checks the startup row against the answering process.
  writeFileSync(path, `${url}\n${pid}\n` + (start ? JSON.stringify(start) + '\n' : ''));
}

/** Pure over the file text and a liveness probe: the URL when its serving process is alive · null with why otherwise. */
export function readRelayUrl(text: string | null, alive: (pid: number) => boolean): { url: string | null; why: string } {
  if (!text) return { url: null, why: 'no relay serving on HQ (eln brain relay serve not running)' };
  const [url, pidText] = text.split('\n').map(x => x.trim());
  const pid = Number(pidText);
  if (!url || !RELAY_URL_RE.test(url)) return { url: null, why: 'relay url file is empty or not a URL' };
  if (!Number.isInteger(pid) || pid <= 0) return { url: null, why: 'relay url file has no serving pid (written by an older relay?)' };
  if (!alive(pid)) return { url: null, why: `relay process ${pid} is gone (stale url file)` };
  return { url, why: 'serving' };
}

/** SPOT-RELAY-KIT: the spot kit writes the URL ONLY (one line · no serving pid — the relay runs on HQ, not here). HQ's own file always
 *  carries the pid line, so it never reads as a kit file. Pure: the URL, or null. */
export function readKitRelayUrl(text: string | null): string | null {
  const lines = (text ?? '').split('\n').map(x => x.trim()).filter(Boolean);
  return lines.length === 1 && RELAY_URL_RE.test(lines[0]!) ? lines[0]! : null;
}
export function writeKitRelayUrl(url: string, path = relayUrlFile()): boolean {
  if (!RELAY_URL_RE.test(url)) return false;
  // never over HQ's own serving file (it carries the pid line) — set-url on the relay host would break its liveness check
  try { if (readFileSync(path, 'utf8').split('\n').filter(x => x.trim()).length > 1) return false; } catch { /* no file yet */ }
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${url}\n`);
  return true;
}
/** The relay URL this process reaches: a launcher's env pin first, else the spot kit's file — so `eln mission run --agent acp-hq-relay`
 *  and the body door find it on a spot with no env exported by hand. */
export function relayUrlHere(env: Readonly<Record<string, string | undefined>> = process.env, path?: string): string | undefined {
  const pinned = env.ELANOUS_BRAIN_RELAY_URL?.trim();
  if (pinned) return pinned;
  try { return readKitRelayUrl(readFileSync(path ?? relayUrlFile(), 'utf8')) ?? undefined; } catch { return undefined; }
}

const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** Only the relay the file names takes it away: a new generation that ended before it had the main port left the serving one without its
 *  address, and no new body found it for eight minutes (12-25 15:23). */
export function clearRelayUrl(path = relayUrlFile(), pid = process.pid): void {
  try { if (Number(readFileSync(path, 'utf8').split('\n')[1]) === pid) rmSync(path, { force: true }); } catch { /* gone */ }
}

/** Pure: the pin facts from the advertised URL (or null) and the policy. */
export function relayPinFacts(
  url: string | null,
  policy: RelayPolicy,
  urlWhy = 'no relay serving on HQ (eln brain relay serve not running)',
  body = { kind: 'spot-capsule', onHq: false },
  hasToken?: () => boolean,
  paceFactor?: (payer: string) => number | null,
): RelayPinFacts {
  if (!policy.enabled) return { url: null, backend: null, why: 'mix.yaml hq_relay is off or absent' };
  const pick = relayBrainFor(policy, body.kind, body.onHq, paceFactor);
  const backend = parseHqRelayRef(pick.model ?? undefined)?.backend ?? null;
  if (!backend) return { url: null, backend: null, why: pick.why };
  if (!url) return { url: null, backend, why: urlWhy };
  if (hasToken && !hasToken()) return { url: null, backend, why: 'no usable brain-relay token for this host' };
  return { url, backend, why: `relay ${url} · ${backend}` };
}

/** Use the owner-side lease metadata for remote placement. HQ can check its own key cache. */
function capsuleHasRelayToken(host: string, onHq: boolean): boolean {
  if (!onHq) return !!activeRelayLease(host);
  try {
    const { keyFromCacheOrEnv } = require('../../config.js') as typeof import('../../config.js');
    return Boolean(keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN'));
  } catch {
    return false;
  }
}

/** The unexpired relay key this host holds. */
let leaseRows: { of: string; rows: readonly import('../../secret/static-lease.js').StaticLeaseRecord[] } | undefined;
/** The lease rows, read again only when the folder was written: every row is put there by a rename. One account question read all of them three
 *  times, a fifth of a second (12-23 22:16). A folder that cannot be looked at is read as before. */
export function relayLeaseRows(configDir: string, read: (dir: string) => import('../../secret/static-lease.js').StaticLeaseRecord[], folder: string) {
  let of = '';
  try { of = `${configDir}\0${statSync(join(configDir, folder), { bigint: true }).mtimeNs}`; } catch { return read(configDir); }
  if (leaseRows?.of !== of) leaseRows = { of, rows: read(configDir) };
  return leaseRows.rows;
}
export function activeRelayLease(host: string): import('../../secret/static-lease.js').StaticLeaseRecord | null {
  try {
    const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
    const { readStaticLeaseRecords, staticLeaseStatus, STATIC_LEASE_LEDGER_DIR } = require('../../secret/static-lease.js') as typeof import('../../secret/static-lease.js');
    const lease = relayLeaseRows(getElanousConfigDir(), readStaticLeaseRecords, STATIC_LEASE_LEDGER_DIR).filter(row =>
      row.id === 'brain-relay' && row.targetType === 'host' && row.target === host.toLowerCase()).pop();
    return lease && Number.isFinite(Date.parse(lease.expiresAt)) && staticLeaseStatus(lease, Date.now()) === 'active' ? lease : null;
  } catch {
    return null;
  }
}

/** The backends this host's own key opens now · undefined = it holds no key of its own, so the key does not limit it. */
export function hostKeyBackends(host: string, policy: Pick<RelayPolicy, 'spotKey'>): string[] | undefined {
  const key = activeRelayLease(host)?.spotKey;
  return key && spotKeyOpens(key, policy);
}

export function liveRelayPinFacts(body?: { kind: string; onHq: boolean; host: string; gateway?: boolean }): RelayPinFacts {
  let text: string | null = null;
  try { text = readFileSync(relayUrlFile(), 'utf8'); } catch { text = null; }
  const r = readRelayUrl(text, pidAlive);
  const hasToken = body && !body.gateway ? () => capsuleHasRelayToken(body.host, body.onHq) : undefined;
  const { policy, factor } = livePolicy();
  // A spot's own key opens these backends only.
  const own = body && !body.gateway && !body.onHq ? hostKeyBackends(body.host, policy) : undefined;
  return relayPinFacts(r.url, own ? { ...policy, order: policy.order.filter(id => own.includes(id)) } : policy, r.why, body, hasToken, factor);
}

function livePolicy(): { policy: RelayPolicy; factor: (payer: string) => number | null } {
  const { livePacing, llmMixPath } = require('../../kit/resource-facts/llm-mix.js') as typeof import('../../kit/resource-facts/llm-mix.js');
  const { llmPackDir } = require('../../kit/resource-facts/llm-pack.js') as typeof import('../../kit/resource-facts/llm-pack.js');
  const packDir = llmPackDir();
  const { policy } = loadRelayPolicy(llmMixPath(packDir), {});
  const factors = livePacing(undefined, packDir)?.factors;
  return { policy, factor: payer => factors?.[payer] ?? null };
}

/** Free sessions over all backends, from the running relay's own status rows. */
export function liveRelayFree(rows: Parameters<typeof relayFreeSlots>[1]): number {
  const { policy, factor } = livePolicy();
  return relayFreeSlots(policy, rows, factor);
}

/** The relay's recent failures and response time. Only the tail of its audit file is read. null = no file. */
export function liveRelayHealth(sinceMs: number, path = join(relayUrlFile(), '..', 'audit.jsonl')): ReturnType<typeof relayHealth> | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, 1 << 19));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    return relayHealth(buf.toString('utf8').split('\n'), sinceMs);
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
