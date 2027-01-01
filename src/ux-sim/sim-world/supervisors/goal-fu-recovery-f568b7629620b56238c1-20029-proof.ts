import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldScenarios as publicationProof } from './case-repair-c792e6e4-5036-1-rest-remaining.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F568B7629620B56238C1-20029-PROOF',
  title: 'Recorded repair refusal and safe publication',
  async run(ctx) {
    const incident = 'repair-diff-refused — push refused. Repair diff refused for c0839cbd707cc344f65bbfe99f8ec846b0c7280a at 1c75bd51a617159484bb2952aa00f0084f1b28aa: Error: pinned repair base is not an ancestor of the proposed head Repair budget spent.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded refusal must classify as repair-base-moved');
    // The existing scene enters the actual pre-push hook with diverged main, and checks unsafe histories as well.
    const repair = await repairProof[0]!.run(ctx);
    if (!repair.ok) return repair;

    const root = mkdtempSync(join(ctx.universeRoot!, 'publication-unread-'));
    try {
      const goal = writeGoal({ id: 'PROBE', version: '0.4.33', priority: 'P0', title: 'probe', done: 'probe', kind: 'implement', world: 'supervisors' }, 'probe', loadFleetConductorPolicy());
      const command = /and push `([^`]+)`/.exec(goal)?.[1];
      if (!command) return simWorldFailure('publication command missing');
      const log = join(root, 'calls');
      const git = join(root, 'git');
      writeFileSync(git, '#!/bin/sh\necho "$*" >> "$CALLS"\ncase "$1" in branch) echo fleet/probe;; rev-parse) echo 123456789abc;; ls-remote) echo "transport unavailable" >&2; exit 128;; *) echo "unexpected git $*" >&2; exit 99;; esac\n');
      chmodSync(git, 0o755);
      const probe = spawnSync('sh', ['-c', command], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, CALLS: log } });
      const calls = readFileSync(log, 'utf8');
      if (probe.status !== 1 || !probe.stderr.includes('transport unavailable') || calls.includes('push') || calls.includes('switch'))
        return simWorldFailure(`unreadable remote must stop publication: status=${probe.status} stderr=${probe.stderr} calls=${calls}`);
      ctx.recorder.event('publication.read-failed', { status: probe.status, stopped: true });
    } finally { rmSync(root, { recursive: true, force: true }); }

    // The existing scene drives the generated command against a bare remote, including an occupied branch and concurrent writers.
    return await publicationProof[0]!.run(ctx);
  },
}];
