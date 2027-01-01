// CAUSE-ELSEWHERE-8FC685F81C — exercise the shipped release graph fixture on clean main.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const releaseNotesRepairScenario: SimWorldScenario = {
  id: 'CAUSE-ELSEWHERE-8FC685F81C',
  title: 'Release notes repair returns to notes check',
  async run(ctx) {
    const graph = parse(readFileSync(resolve('graphs/release/release-loop.yaml'), 'utf8')) as {
      nodes: Array<{ id: string; type: string }>;
    };
    if (graph.nodes.find((node) => node.id === 'notes-repair')?.type !== 'agent' ||
        graph.nodes.find((node) => node.id === 'notes-recheck')?.type !== 'gate') {
      return simWorldFailure('Raw YAML notes repair and recheck must use id and type');
    }
    const name = 'notes-check fail fixture는 repair 노드 뒤 notes-check로 재진입한다';
    const result = spawnSync(process.execPath, ['test', 'scripts/release-loop/release-loop-graph-publish.test.ts', '--test-name-pattern', name], {
      cwd: resolve('.'), encoding: 'utf8', env: {
        ...process.env,
        ELANOUS_STATE_DIR: ctx.universeRoot,
        ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(ctx.universeRoot),
        TMPDIR: ctx.universeRoot,
      },
    });
    const output = result.stdout + result.stderr;
    ctx.recorder.event('release-selfheal-test', { status: result.status, output });
    if (result.status !== 0 || !output.includes('scripts/release-loop/release-loop-graph-publish.test.ts:') || !output.includes(' 1 pass') || !output.includes(' 0 fail')) {
      return simWorldFailure(`Release self-heal fixture did not pass: ${output}`);
    }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  releaseNotesRepairScenario,
  { ...releaseNotesRepairScenario, id: 'GOAL-LAND-REPAIR-67331-PROOF', title: 'PR 67331 release notes repair proof' },
];
