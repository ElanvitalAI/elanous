import { loadReadinessPolicy } from '../host-readiness/index.js';
import { brainLoginProbe, padMirrorProbe } from '../../secret/codex-cli-mirror.js';
import { fleetCheckoutScript, shellQuote, type FleetConductorPolicy } from './index.js';
import { missionDoorFor, type MissionDoorDecision } from './mission-door.js';

type PadIO = {
  run(script: string, timeout: number): string | null;
  owner(argv: string[]): boolean;
  relayUrl(): string | null;
};

// Only fixed markers cross this boundary. Neither mirror output nor gh responses enter fleet events.
export function missionPad(host: string, remote: boolean, policy: FleetConductorPolicy,
  path: string, relay: string, io: PadIO): MissionDoorDecision {
  const deny = (why: string): MissionDoorDecision => ({ door: 'none', why });
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) return deny('Invalid mission pad');
  const { probeTimeoutSec } = policy.missionDoor;
  const minDiskGib = Math.max(1, loadReadinessPolicy().minFreeGb);
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(policy.placement.repoUrl)?.[1];
  if (!repo) return deny('Unknown mission repository');
  const probe = [
    path,
    'command -v eln >/dev/null || exit 1',
    `df -Pk "$HOME" | awk 'END { exit !($4 >= ${Math.ceil(minDiskGib * 1024 * 1024)}) }' && echo disk=ok`,
    'codex --version 2>/dev/null | grep -Eq "[0-9]+[.][0-9]+[.][0-9]+" && echo version=ok',
    `gh api ${shellQuote('repos/' + repo + '/commits/main')} --silent >/dev/null 2>&1 && echo gh=ok`,
    `eln mission run --help 2>/dev/null | grep -Fq ${shellQuote(relay)} && echo relay=ok`,
    remote ? padMirrorProbe : brainLoginProbe,
    'echo probe=ok',
  ].join('\n');
  const facts = io.run(probe, probeTimeoutSec)?.split(/\r?\n/);
  if (!facts?.includes('probe=ok')) return deny('Pad probe failed');
  if (!facts.includes('disk=ok')) return deny('Insufficient mission disk');
  const relayCli = facts.includes('relay=ok') && policy.yield.missionRelay;
  const fallback = (why: string) => relayCli
    ? missionDoorFor({ nativeLogin: false, relayCli, relayUrl: io.relayUrl(), relayEnabled: true }) : deny(why);
  if (!facts.includes('version=ok')) return fallback('Codex version unavailable');
  if (!facts.includes('gh=ok')) return fallback('GitHub read unavailable');
  const ready = (lines: string[]) => lines.includes('brain_login=ok') && (!remote || lines.includes('brain_mirror=ready'));
  if (!ready(facts)) {
    if (!remote || !io.owner(['codex', 'mirror', 'push', host]) ||
        !ready(io.run(path + '\n' + padMirrorProbe, probeTimeoutSec)?.split(/\r?\n/) ?? []))
      return fallback('Access mirror unavailable');
  }
  const checkout = [path, '(', fleetCheckoutScript(policy), ') >/dev/null 2>&1 && echo fresh=ok'].join('\n');
  if (io.run(checkout, policy.placement.readTimeoutSec)?.trim() !== 'fresh=ok') return deny('Repository refresh failed');
  return { door: 'native', why: 'Codex version, login, GitHub read, checkout and disk verified' };
}
