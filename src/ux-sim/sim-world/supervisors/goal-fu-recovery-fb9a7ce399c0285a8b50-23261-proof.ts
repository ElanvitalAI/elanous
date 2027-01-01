// FU-RECOVERY-FB9A7CE399C0285A8B50-23261 — the checkpoint repair proof must survive a cut and restore its saved work.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentCheckpoint } from '../../../agent/checkpoint.js';
import type { AgentTask } from '../../../agent/types.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'supervisors/GOAL-FU-RECOVERY-FB9A7CE399C0285A8B50-23261-PROOF';
const CELL = 'FU-RECOVERY-FB9A7CE399C0285A8B50-23261';
const CHECKPOINT_ID = 'fu-recovery-fb9a7ce399c0285a8b50-23261';

function git(repo: string, args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
}

function task(): AgentTask {
  return {
    id: 'sim-checkpoint-task',
    definition: { name: 'sim-checkpoint', systemPrompt: 'resume checkpoint work' },
    state: 'pending',
    prompt: 'resume checkpoint work',
    messages: [],
    controller: new AbortController(),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-FB9A7CE399C0285A8B50-23261-PROOF',
  title: 'A checkpoint restores unfinished work after an interrupted subagent step',
  engines: ['legacy'],
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'checkpoint-repo');
    const state = join(ctx.universeRoot, 'checkpoint-state');
    const work = join(repo, 'unfinished.txt');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'sim@example.invalid']);
    git(repo, ['config', 'user.name', 'SimKit']);
    writeFileSync(join(repo, 'README.md'), 'checkpoint proof\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-qm', 'base']);

    const previousState = process.env.ELANOUS_NEXUS_DIR;
    process.env.ELANOUS_NEXUS_DIR = state;
    setTestStateRoot(state);
    try {
      const first = task();
      const checkpoint = new AgentCheckpoint(first, CHECKPOINT_ID, repo);
      await checkpoint.step(async () => {
        writeFileSync(work, 'saved unfinished work\n');
        return 'step saved before interruption';
      }, new AbortController().signal);
      checkpoint.close();

      rmSync(work, { force: true });
      const resumed = task();
      const restored = new AgentCheckpoint(resumed, CHECKPOINT_ID, repo);
      const restoredText = readFileSync(work, 'utf8');
      const receipt = resumed.checkpointReceipt;
      const resumeMessage = resumed.messages.at(-1)?.content;
      const ok = restoredText === 'saved unfinished work\n'
        && receipt?.checkpointId === CHECKPOINT_ID
        && receipt.doneSteps === 1
        && receipt.resumeCount === 1
        && typeof resumeMessage === 'string'
        && resumeMessage.includes('Resume at step 2.')
        && restored.result === undefined;
      ctx.recorder.event('checkpoint.recovery', {
        cell: CELL,
        scene: SCENE,
        restoredText,
        receipt,
        resumeMessage,
      });
      restored.close();
      if (!ok) return { ok: false, diff: JSON.stringify({ restoredText, receipt, resumeMessage, result: restored.result }), reason: 'checkpoint recovery receipt or restored work diverged' };
      return { ok: true };
    } finally {
      setTestStateRoot(null);
      if (previousState === undefined) delete process.env.ELANOUS_NEXUS_DIR;
      else process.env.ELANOUS_NEXUS_DIR = previousState;
    }
  },
}];
