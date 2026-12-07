import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanMemory, ElanMemoryRow } from './elan-memory.js';
import { createElanRemoteOutbox, type RemoteMemoryAddress } from './remote-outbox.js';
import type { ElanSignal } from './signals.js';

export const ELAN_REMOTE_PATH = '/v1/elan/remote';

export function readElanRemoteToken(path: string): string {
  const stat = statSync(path);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error('Elan Nexus token file must be private');
  const token = readFileSync(path, 'utf8').trim();
  if (!token) throw new Error('Elan Nexus token file is empty');
  return token;
}

export function createElanRemoteClient(options: {
  base: string; tokenFile: string; stateRoot: string; fetch?: (input: URL, init: RequestInit) => Promise<Response>;
}) {
  const url = new URL(ELAN_REMOTE_PATH, options.base);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    throw new Error('Elan Nexus requires HTTPS or loopback HTTP');
  const scope = createHash('sha256').update(url.origin).digest('hex');
  async function call<T>(body: object): Promise<T> {
    const res = await (options.fetch ?? fetch)(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${readElanRemoteToken(options.tokenFile)}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Nexus Elan request failed (HTTP ${res.status})`);
    return await res.json() as T;
  }
  const outbox = createElanRemoteOutbox({
    directory: join(options.stateRoot, 'elans', 'remote', scope),
    async send(envelope) {
      const receipt = await call<{ accepted?: boolean }>({ action: 'deliver', envelope });
      if (receipt?.accepted !== true) throw new Error('Nexus did not acknowledge Elan delivery');
    },
  });
  return {
    ...outbox,
    signal(signal: ElanSignal) {
      outbox.enqueue({ kind: 'signal', signal: { ...signal, source: outbox.source } });
    },
    signals(after: number) {
      return call<readonly { cursor: number; signal: ElanSignal }[]>({ action: 'signals', after });
    },
    memory(address: RemoteMemoryAddress, forgetAfterD: number): ElanMemory {
      address = { ...address, instance: createHash('sha256').update(`${outbox.source}:${address.instance}`).digest('hex') };
      return {
        graphId: `elan.${address.template}.${address.area}`,
        async recall(goal, topK, maxLessons) {
          await outbox.flush();
          return call<readonly ElanMemoryRow[]>({ action: 'recall', address, goal, topK, maxLessons });
        },
        async record(key, text) {
          outbox.enqueue({ kind: 'remember', address, key, text, forgetAfterD });
        },
        async promote(keys, approvedBy) {
          outbox.enqueue({ kind: 'promote', address, keys, approvedBy });
        },
      };
    },
  };
}

export type ElanRemoteClient = ReturnType<typeof createElanRemoteClient>;

export function configuredElanRemote(stateRoot: string, env: NodeJS.ProcessEnv = process.env): ElanRemoteClient | null {
  const tokenFile = env.ELANOUS_ELAN_REMOTE_TOKEN_FILE?.trim();
  if (!tokenFile) return null;
  const base = env.ELANOUS_NEXUS_URL?.trim();
  if (!base) throw new Error('Elan remote token configured without ELANOUS_NEXUS_URL');
  return createElanRemoteClient({ base, tokenFile, stateRoot });
}
