import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { declaredHqHost } from '../hq/declaration.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { liveFleetIdentity } from '../worker/fleet-hq.js';
import { loadMissionHarvestPolicy } from '../kit/fleet-conductor/mission-harvest.js';
import { hqBranchRefusalText, missionEndedAtHq } from '../autopilot/mission-run-lock.js';
import { debug } from '../debug/log.js';

export interface HqBranchSnapshot { text: string; host: string; /** Whether a registered mission is over; asked only for a registration that stands in the way. */ ended?: (missionId: string) => boolean }

/** A null snapshot means no HQ is configured. */
export function liveHqBranchSnapshot(): HqBranchSnapshot | null {
  const hq = declaredHqHost();
  if (!hq) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(hq)) throw new Error('Invalid HQ host');
  const host = hostname();
  const policy = loadMissionHarvestPolicy();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(policy.inbox)) throw new Error('Invalid HQ inbox name');
  const identity = liveFleetIdentity(host);
  if (identity.hqIdentity === 'hq') {
    const dir = join(effectiveInstanceRoot(), 'loop-agents', 'fleet-conductor');
    const ended = (missionId: string) => missionEndedAtHq(dir, missionId);
    try { return { text: readFileSync(join(dir, policy.inbox), 'utf8'), host, ended }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', host }; throw error; }
  }
  const path = `$HOME/.elanous/loop-agents/fleet-conductor/${policy.inbox}`;
  const dir = '$HOME/.elanous/loop-agents/fleet-conductor';
  const ask = (command: string) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '--', hq, command], { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024 });
  const read = ask(`if test -e "${path}"; then cat "${path}"; fi`);
  if (read.error || read.status !== 0) throw new Error('HQ mission records could not be read');
  return { text: read.stdout, host, ended: missionId => /^[0-9a-f-]{36}$/i.test(missionId) && ask(`grep -qF '"${missionId}"' "${dir}"/ended-batches/*.tsv`).status === 0 };
}

/** Guard the real mission door, before creating a mission or starting its worker. */
export async function missionHqBranchRefusal(cwd: string, reason: string | undefined, snapshot: () => HqBranchSnapshot | null | Promise<HqBranchSnapshot | null> = liveHqBranchSnapshot): Promise<string | null> {
  if (reason !== undefined && !reason.trim()) return 'A duplicate override requires a nonblank reason';
  let hq: HqBranchSnapshot | null;
  // HQ out of reach (asleep, no road from this server) must not stop the missions of a whole server: say so and go on.
  try { hq = await snapshot(); }
  catch (error) { debug.log('agent-mission', 'hq-branch-records-unread', { error: String(error).slice(0, 160) }, { level: 'warn' }); return null; }
  if (!hq) return null;
  const branch = spawnSync('git', ['-C', cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8', timeout: 5000 });
  if (branch.error || branch.status !== 0) return null; // no branch here: a detached checkout or a plain folder
  return hqBranchRefusalText(hq.text, branch.stdout.trim(), hq.host, reason, hq.ended);
}
