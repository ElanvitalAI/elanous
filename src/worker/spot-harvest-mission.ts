import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerMissionOutCommand } from '../agent-mission/mission-out.js';
import { loadMissionHarvestPolicy, registrationRefusal, type MissionRegistration } from '../kit/fleet-conductor/mission-harvest.js';

/** Start the ordinary mission door in an isolated, harvestable branch. The returned ID is the door's ID. */
export async function startSpotHarvestMission(input: { repo: string; dir: string; branch: string; base: string; prompt: string; registration: Omit<MissionRegistration, 'at'> }, deps: { stateRoot?: () => string; startWorker?: (root: string, missionId: string) => number; resolveNexusUrl?: () => string | null } = {}): Promise<{ missionId: string; checkout: string }> {
  const checkout = join(dirname(input.repo), `spot-worktree-${crypto.randomUUID()}`);
  const refusal = registrationRefusal({ ...input.registration, checkout });
  if (refusal) throw new Error(refusal);
  if (input.branch !== input.registration.branch) throw new Error('Branch does not match registration');
  const { hqBranchRefusal, missionEndedAtHq } = await import('../autopilot/mission-run-lock.js');
  const branchRefusal = hqBranchRefusal(input.dir, input.branch, input.registration.host, input.registration.duplicateOverrideReason);
  if (branchRefusal) throw new Error(branchRefusal);
  mkdirSync(join(input.dir, 'spot-worktrees'), { recursive: true });
  execFileSync('git', ['-C', input.repo, 'worktree', 'add', '-b', input.branch, checkout, input.base], { stdio: 'pipe' });
  let started = false;
  try {
    let output = '';
    let error = '';
    const program = new Command().exitOverride();
    registerMissionOutCommand(program, { ...deps, branchOverrideReason: input.registration.duplicateOverrideReason,
      hqBranchSnapshot: () => {
        let text: string;
        try { text = readFileSync(join(input.dir, loadMissionHarvestPolicy().inbox), 'utf8'); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; text = ''; }
        return { text, host: input.registration.host, ended: id => missionEndedAtHq(input.dir, id) };
      },
      write: text => { output += text; }, error: text => { error += text; } });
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
