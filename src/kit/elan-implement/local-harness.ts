import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { batchSlots, liveBatchHost, loadFleetBatchPolicy } from '../../worker/fleet-batch.js';
import { liveFleetIdentity } from '../../worker/fleet-hq.js';
import type { BodyDoorPort, liveRepairConductorFleet } from './live.js';

// A tick exits before its child. Match the unique goals file as well as the PID before signalling a later process.
function running(run: string, runs: string): number | null {
  const match = /^local:(\d+):([a-f0-9-]+)$/u.exec(run);
  if (!match) return null;
  const ps = spawnSync('ps', ['-ww', '-p', match[1]!, '-o', 'args='], { encoding: 'utf8' });
  return ps.stdout?.includes(join(runs, match[2]! + '.json')) ? Number(match[1]) : null;
}

/** This machine may run one more local body now: it is not headquarters and the batch has a free slot. */
function liveSlot(): boolean {
  const host = liveBatchHost();
  const policy = loadFleetBatchPolicy();
  return !(policy.refuseLocalOnHq && liveFleetIdentity(host.hostname).hqIdentity !== 'other') && Boolean(batchSlots(host, policy).slots);
}

export function localHarnessDoor(repo: string, runs: string, actor: string, legacy: ReturnType<typeof liveRepairConductorFleet> | null,
  hasSlot: () => boolean = liveSlot): BodyDoorPort {
  return {
    async start(t) {
      if (!hasSlot()) return { refused: 'No eligible local harness slot' };
      mkdirSync(runs, { recursive: true });
      const key = randomUUID();
      const goals = join(runs, key + '.json');
      writeFileSync(goals, JSON.stringify([{ id: t.cell, cell: t.cell, ...(t.pr !== null ? { pr: t.pr } : {}), goal: t.brief, seat: actor, indivisible: true, ...(t.brain ? { brain: t.brain } : {}) }]));
      const fd = openSync(join(runs, key + '.log'), 'a');
      try {
        const child = spawnElanous(['fleet', 'batch', '--repo', repo, '--goals-file', goals, '--local-only', '--json'],
          { cwd: repo, detached: true, stdio: ['ignore', fd, fd] });
        await new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
        child.unref();
        return { run: `local:${child.pid}:${key}` };
      } finally { closeSync(fd); }
    },
    async observe(l) {
      if (l.run.startsWith('conductor:')) {
        const c = await legacy?.collect(l.run);
        return { state: c && 'final' in c && c.final ? 'ended' : 'working' };
      }
      return { state: running(l.run, runs) ? 'working' : 'ended' };
    },
    async stop(l, why) {
      if (l.run.startsWith('conductor:')) { await legacy?.stop(l.run, why); return; }
      const pid = running(l.run, runs);
      if (pid) process.kill(pid, 'SIGINT');
    },
  };
}
