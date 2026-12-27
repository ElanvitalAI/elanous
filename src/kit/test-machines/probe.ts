// What the guardian's round sees: does each test machine answer, and which PCs does its Mac hold. It only looks: nothing is started or changed.
import { spawnSync } from 'node:child_process';
import type { TestMachine } from './index.js';

export type Look = (at: string | null, command: string) => { ok: boolean; out: string };
const LOOK_MS = 15_000; // not-policy: one machine that sleeps never holds the round

const live: Look = (at, command) => {
  const r = at === null ? spawnSync('sh', ['-c', command], { encoding: 'utf8', timeout: LOOK_MS })
    : spawnSync('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', at, command], { encoding: 'utf8', timeout: LOOK_MS });
  return { ok: r.status === 0, out: r.stdout ?? '' };
};

/** `carrier: here` is this computer; any other carrier and `entry.ssh` are ssh names. A cloud machine is made when it is asked for, so it is not looked at. */
export function lookAtTestMachines(rows: readonly TestMachine[], look: Look = live): Record<string, { reachable: boolean; vms?: string[] }> {
  const seen: Record<string, { reachable: boolean; vms?: string[] }> = {};
  for (const row of rows) {
    if (row.cloud || row.personal) continue;
    const key = row.carrier ?? row.id, at = row.carrier ?? row.entry.ssh;
    if (seen[key] || !at) continue;
    const carries = rows.some(r => r.carrier === key && !r.personal);
    const r = look(at === 'here' ? null : at, carries ? 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin" prlctl list -a -o name' : 'true');
    seen[key] = { reachable: r.ok, ...(carries && r.ok ? { vms: r.out.split('\n').slice(1).map(l => l.trim()).filter(Boolean) } : {}) };
  }
  return seen;
}
