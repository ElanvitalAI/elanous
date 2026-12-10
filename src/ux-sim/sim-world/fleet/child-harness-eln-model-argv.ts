// Done-when: eln-model child argv is `agent --json` followed by the unchanged goal, without root-only provider/model flags.
// Done-when: the child receives the selected model as ELANOUS_LLM_MODEL in its actual process environment.
// Done-when: the model and goal remain distinct when a second model is selected.
// Done-when: a provider-rejection edge (a model id that is not a model id shape) refuses the spawn — no child starts.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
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
    // the fleet appends the verify_how block to the goal text — the goal the child sees starts with the requested goal
    const argvTail = (s: { argv: string[] } | undefined) => s ? [s.argv.slice(-3)[0], s.argv.slice(-3)[1], s.argv.slice(-3)[2] ?? ''] : [];
    const goalOk = (s: { argv: string[] } | undefined) => {
      const tail = argvTail(s);
      return tail[0] === 'agent' && tail[1] === '--json' && (tail[2] ?? '').startsWith('fix the widget');
    };
    if (!first || !goalOk(first) || first.argv.includes('--provider') || first.argv.includes('--model')) {
      return { ok: false, diff: 'eln-model child argv still contains root-only provider/model flags', reason: 'eln-model child argv still contains root-only provider/model flags' };
    }
    if (first.model !== 'test-model-alpha') return { ok: false, diff: 'selected model is not passed in ELANOUS_LLM_MODEL', reason: 'selected model is not passed in ELANOUS_LLM_MODEL' };
    if (!second || second.model !== 'test-model-beta' || !goalOk(second) || second.argv.includes('--provider') || second.argv.includes('--model')) {
      return { ok: false, diff: 'second selected model or unchanged goal is not passed correctly', reason: 'second selected model or unchanged goal is not passed correctly' };
    }
    // provider-rejection edge: a model id that is not the shape the fleet accepts (spaces) is refused before any child starts
    ctx.recorder.step('spawn:provider-rejection');
    const edgeDir = mkdtempSync(join(tmpdir(), 'eln-model-argv-edge-'));
    let refusedLine: string | null = null;
    try {
      const edgeStore = new WorkerRegistryStore(join(edgeDir, 'registry.sqlite'));
      try {
        const edgeFleet = createWorkerFleet({ store: edgeStore, drivers: [driver] });
        const refused = await edgeFleet.spawn({ target: 'child-harness', owner: 'sim-edge', goal: 'fix the widget',
          params: { repo, runtime: 'eln-model', model: 'not a model!' } });
        if (refused.ok) return { ok: false, diff: 'provider rejection edge: a bad model id started a child', reason: 'provider rejection edge: a bad model id started a child' };
        refusedLine = refused.ok === false && 'refused' in refused ? refused.refused : null;
        if (starts.length !== 2) return { ok: false, diff: 'provider rejection edge: a refused spawn still started a child process', reason: 'provider rejection edge: a refused spawn still started a child process' };
      } finally { edgeStore.close(); }
    } finally { rmSync(edgeDir, { recursive: true, force: true }); }
    ctx.recorder.event('child-harness.provider-rejection', { refused: refusedLine });
    if (!refusedLine || !refusedLine.includes('is not a model id')) {
      return { ok: false, diff: 'provider rejection edge: the refusal line does not name the bad model id', reason: 'provider rejection edge: the refusal line does not name the bad model id' };
    }
    return { ok: true };
  },
}];
