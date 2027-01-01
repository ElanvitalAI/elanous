// A real resumed runner is killed while a fake command device is waiting.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNNER-STALE-LOCK-RECLAIM',
  title: 'A killed resume leaves a reclaimable lock; a live owner is protected',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lock-scene');
    mkdirSync(root, { recursive: true });
    const graph = join(root, 'graph.yaml');
    const ready = join(root, 'ready');
    writeFileSync(join(root, 'recipes.yaml'), 'gate:\n  approval: "Proceed?"\nwork:\n  command: fake-work\n');
    writeFileSync(graph, `graph_id: lock-scene
version: 1
entry_node: gate
terminal_nodes: [done, failed]
nodes:
  - { node_id: gate, kind: judge, recipe: 'approval:gate', max_visits: 1 }
  - { node_id: work, kind: agent, recipe: 'cmd:work', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: gate, on: outcome, map: { ok: work, fail: failed } }
  - { from: work, to: done }
`);
    const initial = await runGraph(graph, { runId: 'run-1', quiet: true, deps: { root } });
    if (initial.status !== 'awaiting-approval') throw new Error(`initial status ${initial.status}`);
    decideGraphApproval('lock-scene', 'run-1', 'approved', 'sim', root);
    const module = fileURLToPath(new URL('../../../graph-runner/runner.ts', import.meta.url));
    const script = join(root, 'child.ts');
    writeFileSync(script, `import { runGraph } from ${JSON.stringify(module)};\nimport { writeFileSync } from 'node:fs';\nawait runGraph(${JSON.stringify(graph)}, { resumeRunId: 'run-1', quiet: true, deps: { root: ${JSON.stringify(root)}, runBash: async () => { writeFileSync(${JSON.stringify(ready)}, 'ready'); await new Promise(() => {}); } } });\n`);
    const child = spawn(process.execPath, [script], { stdio: 'ignore' });
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    try {
      for (let i = 0; i < 200 && !existsSync(ready) && child.exitCode === null; i++) await new Promise(r => setTimeout(r, 25));
      if (!existsSync(ready)) throw new Error('child did not reach fake work device');
      const lock = `${initial.statePath}.resume.lock`;
      const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')) as { pid: number; claimedAt: string };
      if (owner.pid !== child.pid || !Number.isFinite(Date.parse(owner.claimedAt))) throw new Error('lock owner or creation timestamp missing');
      let refused = false;
      try { await runGraph(graph, { resumeRunId: 'run-1', quiet: true, deps: { root } }); }
      catch (error) { refused = String(error).includes('run is already being resumed'); }
      if (!refused || !existsSync(lock)) throw new Error('live owner was not protected');
      child.kill('SIGKILL');
      await exited;
      if (!existsSync(lock)) throw new Error('SIGKILL did not leave lock');
      const calls: string[] = [];
      const result = await runGraph(graph, { resumeRunId: 'run-1', quiet: true, deps: { root, runBash: async command => {
        calls.push(command); return { stdout: '', stderr: '', exitCode: 0 };
      } } });
      if (result.status !== 'done' || result.path.join(',') !== 'gate,work,done' || calls.join(',') !== 'fake-work' || existsSync(lock))
        throw new Error(`wrong recovery: ${result.status} ${result.path.join(',')} ${calls.join(',')}`);
      ctx.recorder.event('lock-recovery', { liveRefused: true, killed: true, continued: true });
      return { ok: true };
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    }
  },
}];
