// Done-when: eln-model child argv is `agent --json` followed by the unchanged goal, without root-only provider/model flags.
// Done-when: the child receives the selected model as ELANOUS_LLM_MODEL in its actual process environment.
// Done-when: the model and goal remain distinct when a second model is selected.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-ELN-MODEL-ARGV',
  title: 'Child harness eln-model passes its model through environment without root-only flags',
  async run(ctx) {
    const starts: { argv: string[]; model: string | undefined }[] = [];
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => {
        if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
        return args[0] === 'rev-parse' ? 'base0\n' : '';
      },
      start: (argv, _cwd, env) => {
        starts.push({ argv: [...argv], model: env.ELANOUS_LLM_MODEL });
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(JSON.stringify({ sessionId: 's1', reply: 'CHILD_HARNESS_END blocked simulated' }) + '\n'));
          child.emit('close', 0);
        }, 0);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    for (const model of ['test-model-alpha', 'test-model-beta']) {
      ctx.recorder.step(`spawn:${model}`);
      await driver.spawn({ owner: 'sim', goal: 'fix the widget', params: { repo, runtime: 'eln-model', model } }, policy, () => {});
    }
    ctx.recorder.event('child-harness.starts', { starts });
    const first = starts[0]; const second = starts[1];
    if (!first || JSON.stringify(first.argv.slice(-3)) !== JSON.stringify(['agent', '--json', 'fix the widget']) || first.argv.includes('--provider') || first.argv.includes('--model')) {
      return { ok: false, diff: 'eln-model child argv still contains root-only provider/model flags', reason: 'eln-model child argv still contains root-only provider/model flags' };
    }
    if (first.model !== 'test-model-alpha') return { ok: false, diff: 'selected model is not passed in ELANOUS_LLM_MODEL', reason: 'selected model is not passed in ELANOUS_LLM_MODEL' };
    if (!second || second.model !== 'test-model-beta' || JSON.stringify(second.argv.slice(-3)) !== JSON.stringify(['agent', '--json', 'fix the widget']) || second.argv.includes('--provider') || second.argv.includes('--model')) {
      return { ok: false, diff: 'second selected model or unchanged goal is not passed correctly', reason: 'second selected model or unchanged goal is not passed correctly' };
    }
    return { ok: true };
  },
}];
