import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerMissionOutCommand } from '../agent-mission/mission-out.js';
import { registrationRefusal, type MissionRegistration } from '../kit/fleet-conductor/mission-harvest.js';

/** Start the ordinary mission door in an isolated, harvestable branch. The returned ID is the door's ID. */
export async function startSpotHarvestMission(input: { repo: string; dir: string; branch: string; base: string; prompt: string; registration: Omit<MissionRegistration, 'at'> }): Promise<{ missionId: string; checkout: string }> {
  const checkout = join(dirname(input.repo), `spot-worktree-${crypto.randomUUID()}`);
  const refusal = registrationRefusal({ ...input.registration, checkout });
  if (refusal) throw new Error(refusal);
  mkdirSync(join(input.dir, 'spot-worktrees'), { recursive: true });
  execFileSync('git', ['-C', input.repo, 'worktree', 'add', '-b', input.branch, checkout, input.base], { stdio: 'pipe' });
  let started = false;
  try {
    let output = '';
    let error = '';
    const program = new Command().exitOverride();
    registerMissionOutCommand(program, { write: text => { output += text; }, error: text => { error += text; } });
    await program.parseAsync(['mission', 'run', '--prompt', input.prompt, '--workdir', checkout, '--deliverable', 'code', '--out', join(input.dir, 'spot-worktrees', `${checkout.split('/').at(-1)}.md`), '--json'], { from: 'user' });
    const result = JSON.parse(output) as { missionId?: string; status?: string; error?: string };
    if (!result.missionId || result.status !== 'running') throw new Error(result.error || error || `mission did not start: ${output.trim()}`);
    started = true;
    return { missionId: result.missionId, checkout };
  } finally {
    if (!started) {
      try { execFileSync('git', ['-C', input.repo, 'worktree', 'remove', '--force', checkout], { stdio: 'ignore' }); } catch { /* retain recoverable worktree */ }
      try { execFileSync('git', ['-C', input.repo, 'branch', '-D', input.branch], { stdio: 'ignore' }); } catch { /* branch may not exist */ }
    }
  }
}
