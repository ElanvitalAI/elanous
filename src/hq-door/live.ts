// HQ-DOOR-LIVE — the program `eln hq-door run`: it dials the relay with a key of its own and answers only what `door.ts` lets through. It
// holds no token of the headquarters' service, only a key that opens the written list (outside.ts); switching this off changes nothing there.
import { join } from 'node:path';
import limits from '../../graphs/policies/hq-door.yaml';
import servicePorts from '../../graphs/policies/nexus-ports.yaml';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { handleDesignBoards } from '../nexus/api/design-boards.js';
import { handleDesignDocs } from '../nexus/api/design-docs.js';
import { companyOperator, hqOperatorPolicy } from '../nexus/api/hq-operator-session.js';
import { loadTailnetAccessPolicy } from '../nexus/api/tailnet-auth.js';
import { connectRelayHost, loadOrCreateRelayHostIdentity, type RelayHostConnection } from '../relay/host-connector.js';
import { ownOutsideKey } from './outside.js';
import { createHqDoor, type HqDoorPorts } from './door.js';
import { readKept } from './kept.js';

/** The door's own key: never the key of the headquarters' service. */
export const doorIdentityFile = (dir = getElanousConfigDir()): string => join(dir, 'relay', 'hq-door-key.json');

const SERVICE_PORT = (servicePorts as { production: { nexus: number } }).production.nexus;
/** The headquarters' service on this same computer, with the door's own key. Nothing else of this program knows the key. */
export function serviceBehind(dir = getElanousConfigDir(), at = `http://127.0.0.1:${SERVICE_PORT}`): (req: Request) => Promise<Response> {
  const key = ownOutsideKey(dir);
  return async (req) => {
    const url = new URL(req.url), headers = new Headers(req.headers);
    headers.set('authorization', `Bearer ${key}`);
    return fetch(`${at}${url.pathname}${url.search}`, { method: req.method, headers, ...(req.method === 'GET' ? {} : { body: await req.arrayBuffer() }), signal: req.signal, redirect: 'manual' });
  };
}

/** `gate`: the headquarters' own list (its company and its address at the member server). */
export function liveDoorPorts(gate: string, pages: string, dir = getElanousConfigDir()): HqDoorPorts {
  const policy = hqOperatorPolicy(loadTailnetAccessPolicy(gate));
  if (!policy) throw new Error('This computer is no headquarters: its gate names no company');
  const only = (folder: string) => ({ resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) });
  return {
    dir, pages, near: `${policy.address}/app/hq/#go`, signIn: { origin: new URL(limits.sign_in_page).origin, page: limits.sign_in_page },
    operator: (ticket) => companyOperator(ticket, policy, (url, init) => fetch(url, init)),
    boards: (req, pathname, folder) => handleDesignBoards(req, pathname, { ...only(folder), embeds: 'open' }),
    service: serviceBehind(dir),
    docs: (req, folder) => handleDesignDocs(req, { ...only(folder), projectFolder: () => null }),
  };
}

export interface RunningDoor { readonly state: () => 'shut' | 'dialling' | 'connected'; readonly stop: () => void }
/** Follows the file: `eln hq-door off` cuts the line within `look_ms`, `on` dials. */
export function runHqDoor(ports: HqDoorPorts, connect: typeof connectRelayHost = connectRelayHost, own = () => loadOrCreateRelayHostIdentity(doorIdentityFile(ports.dir))): RunningDoor {
  const answer = createHqDoor(ports);
  let line: RelayHostConnection | undefined, dialling: AbortController | undefined, relay = '', notBefore = 0, stopped = false;
  const cut = (): void => { dialling?.abort(); dialling = undefined; line?.close(); line = undefined; };
  const dial = async (to: string): Promise<void> => {
    const mine = dialling = new AbortController();
    relay = to; notBefore = Date.now() + limits.dial_again_ms;
    try {
      const identity = await own();
      let gone = false;
      const made = await connect({ relayUrl: to, daemonKeys: identity.daemonKeys, hostSigningKey: identity.hostSigningKey, signal: mine.signal, handleRequest: answer, largeInPieces: true,
        onClose: () => { gone = true; if (dialling === mine) { line = undefined; dialling = undefined; } debug.log('hq-door', 'line-gone', {}); },
        onError: (error) => debug.log('hq-door', 'line-error', { error: error.message }, { level: 'warn' }) });
      if (mine.signal.aborted) made.close(); else if (!gone) { line = made; debug.log('hq-door', 'line-open', { serverId: made.serverId }); }
    } catch (error) {
      if (dialling === mine) dialling = undefined;
      debug.log('hq-door', 'line-failed', { error: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    }
  };
  const look = (): void => {
    if (stopped) return;
    let want = '';
    try { const kept = readKept(ports.dir); want = kept.open ? kept.relay : ''; } catch (error) { debug.log('hq-door', 'cannot-read', { error: String(error) }, { level: 'error' }); }
    if (dialling && want !== relay) { cut(); notBefore = 0; }
    if (want && !dialling && Date.now() >= notBefore) void dial(want);
  };
  look();
  const timer = setInterval(look, limits.look_ms); // wait-reason: follows the owner's switch and dials again after a cut
  return { state: () => (line ? 'connected' : dialling ? 'dialling' : 'shut'), stop: () => { stopped = true; clearInterval(timer); cut(); } };
}
