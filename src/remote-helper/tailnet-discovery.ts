import { spawnTailnetStatus } from '../kit/tailnet-status.js';
import { parseTailnetPeers } from '../bots/screen-url.js';
import { debug } from '../debug/log.js';

export interface TailnetDiscoveryDeps {
  status?: () => Promise<string>;
  hosts?: () => Promise<readonly string[]>;
}

/** Discovery is observation, not authorization. Execution rechecks fleet eligibility and SSH access. */
export async function discoverTailnetDevices(deps: TailnetDiscoveryDeps = {}) {
  const raw = await (deps.status ?? (async () => {
    const result = spawnTailnetStatus();
    if (result.error || result.status !== 0) throw Error('Tailnet discovery unavailable. Check Tailscale and retry.');
    return result.stdout;
  }))();
  let status;
  try { status = JSON.parse(raw); } catch { throw Error('Invalid tailnet status. Check Tailscale and retry.'); }
  const peers = parseTailnetPeers(status);
  if (!peers || status.BackendState !== 'Running') throw Error('Tailnet is not running. Connect Tailscale and retry.');
  const hosts = await (deps.hosts ?? (async () => {
    const { fleetHosts, parseBrowserFleetPolicy } = await import('../nexus/worker-registry/browser-fleet.js');
    return fleetHosts(parseBrowserFleetPolicy().hostSelector);
  }))();
  const normalize = (name: string) => name.toLowerCase().replace(/\.$/, '');
  const names = [...new Set(peers.map(peer => normalize(peer.dnsName)))]
    .filter(name => /^[a-z0-9][a-z0-9.-]*$/.test(name)).sort();
  const devices = names.map(name => {
    // An ambiguous short name never produces a runnable selection.
    const candidates = hosts.filter(host => normalize(host) === name ||
      (normalize(host) === name.split('.')[0] && names.filter(n => n.split('.')[0] === normalize(host)).length === 1));
    return { name, host: candidates.length === 1 ? candidates[0] : null };
  });
  debug.log('tailnet.discovery', 'devices', { discovered: devices.length, eligible: devices.filter(d => d.host).length });
  return devices;
}
