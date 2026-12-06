// HQ-ACP-RELAY — what HQ's fleet conductor knows about its own relay: the URL the running `eln brain relay serve` advertised
// (<state>/brain-relay/url · written at start, removed at stop) ⊕ the first enabled backend of mix.yaml hq_relay.order.
// No literal host or address anywhere: the serving process writes what it listens on. 🔗 내부 문서 `WORKER-UNIFY` §20.
import { readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RelayPinFacts } from '../../kit/fleet-conductor/graph-nodes.js';
import { liveRelayPolicy, type RelayPolicy } from './policy.js';

export function relayUrlFile(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { elanousStateDir } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  return join(elanousStateDir(), 'brain-relay', 'url');
}

/** line 1 = the URL · line 2 = the serving pid (a relay that died without its stop hook leaves a file whose pid is gone) */
export function writeRelayUrl(url: string, path = relayUrlFile(), pid = process.pid): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${url}\n${pid}\n`);
}

/** Pure over the file text and a liveness probe: the URL when its serving process is alive · null with why otherwise. */
export function readRelayUrl(text: string | null, alive: (pid: number) => boolean): { url: string | null; why: string } {
  if (!text) return { url: null, why: 'no relay serving on HQ (eln brain relay serve not running)' };
  const [url, pidText] = text.split('\n').map(x => x.trim());
  const pid = Number(pidText);
  if (!url || !/^https?:\/\/[A-Za-z0-9.:\[\]-]+\/?$/.test(url)) return { url: null, why: 'relay url file is empty or not a URL' };
  if (!Number.isInteger(pid) || pid <= 0) return { url: null, why: 'relay url file has no serving pid (written by an older relay?)' };
  if (!alive(pid)) return { url: null, why: `relay process ${pid} is gone (stale url file)` };
  return { url, why: 'serving' };
}

const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
export function clearRelayUrl(path = relayUrlFile()): void { try { rmSync(path, { force: true }); } catch { /* gone */ } }

/** Pure: the pin facts from the advertised URL (or null) and the policy. */
export function relayPinFacts(url: string | null, policy: RelayPolicy, urlWhy = 'no relay serving on HQ (eln brain relay serve not running)'): RelayPinFacts {
  if (!policy.enabled) return { url: null, backend: null, why: 'mix.yaml hq_relay is off or absent' };
  const backend = policy.order.find(id => policy.backends[id]?.enabled) ?? null;
  if (!backend) return { url: null, backend: null, why: 'no enabled hq_relay backend' };
  if (!url) return { url: null, backend, why: urlWhy };
  return { url, backend, why: `relay ${url} · ${backend}` };
}

export function liveRelayPinFacts(): RelayPinFacts {
  let text: string | null = null;
  try { text = readFileSync(relayUrlFile(), 'utf8'); } catch { text = null; }
  const r = readRelayUrl(text, pidAlive);
  return relayPinFacts(r.url, liveRelayPolicy().policy, r.why);
}
