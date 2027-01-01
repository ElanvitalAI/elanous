import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64980-PROOF',
  title: 'File-backed imported graph assertions detect incorrect results',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const dir = join(repo, 'src/graph-v2');
    const source = await Bun.file(join(dir, 'n8n-import.sim.test.ts')).text();
    const relocated = source.replace("from 'yaml'", `from '${repo}/node_modules/yaml/dist/index.js'`)
      .replaceAll("from '../graph-runner/", `from '${repo}/src/graph-runner/`)
      .replaceAll("from './lower.js'", `from '${dir}/lower.js'`)
      .replaceAll("from './n8n-import.js'", `from '${dir}/n8n-import.js'`)
      .replaceAll('import.meta.dir', JSON.stringify(dir));
    const needle = '  return runGraph(graphPath, { resumeRunId: paused.runId, quiet: true, deps });';
    const mutations = [
      { name: 'failed exit', code: "if (outcome === 'failed' && state.unitCalls?.length) state.unitCalls.at(-1)!.exit = 'done';" },
      { name: 'named exit', code: "if (outcome === 'rework' && state.unitCalls?.length) state.unitCalls.at(-1)!.exit = 'done';" },
      { name: 'named output', code: "if (outcome === 'rework') { const call = state.nodes.find(n => n.nodeId === 'execute-market-quote'); if (call) call.output = JSON.stringify({ outcome: 'wrong' }); }" },
    ];
    if (!relocated.includes(needle)) return { ok: false, reason: 'file caller entrance missing', diff: needle };
    const run = (name: string, text: string) => {
      const file = join(ctx.universeRoot, `${name}.test.ts`);
      writeFileSync(file, text);
      return spawnSync(process.execPath, ['test', file], { cwd: repo, encoding: 'utf8', env: { ...process.env, NODE_PATH: join(repo, 'node_modules') } });
    };
    const baseline = run('baseline', relocated);
    if (baseline.status !== 0 || !baseline.stderr.includes('4 pass')) return { ok: false, reason: 'unmodified tests failed', diff: baseline.stderr };
    for (const mutation of mutations) {
      const changed = relocated.replace(needle, `  const state = await runGraph(graphPath, { resumeRunId: paused.runId, quiet: true, deps });\n  ${mutation.code}\n  return state;`);
      const result = run(mutation.name.replaceAll(' ', '-'), changed);
      if (result.status === 0 || !result.stderr.includes('(fail) SIM-GRAPH-COMPOSE-C5:'))
        return { ok: false, reason: `${mutation.name} was not detected`, diff: result.stderr };
      ctx.recorder.event('mutation-detected', { name: mutation.name });
    }
    return { ok: true };
  },
}];
