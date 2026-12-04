// ELANOUS-BROWSER-EXT-COMPANION — where the running hub says how to reach it (~/.elanous/companion/<discovery_file>, 0600).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCompanionPolicy, type CompanionPolicy } from './protocol.js';

export function companionDir(home: string): string { return join(home, '.elanous', 'companion'); }

/** {port, token} of the running hub, or null. */
export function readHubDiscovery(home: string, policy: CompanionPolicy = parseCompanionPolicy()): { port: number; token: string } | null {
  const path = join(companionDir(home), policy.hub.discoveryFile);
  if (!existsSync(path)) return null;
  try {
    const d = JSON.parse(readFileSync(path, 'utf8')) as { port?: unknown; token?: unknown };
    return typeof d.port === 'number' && typeof d.token === 'string' ? { port: d.port, token: d.token } : null;
  } catch { return null; }
}
