import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as yaml } from 'yaml';
import { runVaultNote } from '../../../../scripts/release-loop/vault-note-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-SHARED-RED-A06E48EF82CCDD8AD3E1929C-PROOF';
const repo = resolve(import.meta.dir, '../../../..');
const testName = 'published graph vault-note recipe renders the cutoff manifest and keeps the route to ops-upgrade';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Published vault note cutoff and upgrade route',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const vault = join(root, 'vault');
      const dir = join(root, 'release', '0.2.14');
      mkdirSync(join(dir, 'prepared'), { recursive: true });
      writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '0.2.14', tag: 'v0.2.14', sourceCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', publishedAt: '2026-10-05T09:00:00Z', publicRepo: 'ElanvitalAI/elanous' }));
      writeFileSync(join(dir, 'prepared', 'notes-draft.md'), '# Release\n- Change\n');
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: '0.2.14', baseline: { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }, cutoff: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, in: [
        { sha: 'cccccccccccccccccccccccccccccccccccccccc', title: '하니스 검증 개선', prNumber: 1, line: '하니스 검증 개선' },
        { sha: 'dddddddddddddddddddddddddddddddddddddddd', title: '지식 교훈 축적', prNumber: 2, line: '지식 교훈 축적' },
      ] }));
      const result = runVaultNote({ input: { version: '0.2.14', previousVersion: '0.2.13' }, outputs: { verify: { outcome: 'ok' } } }, { instanceRoot: root, productionRoot: root, vaultRoot: vault, checklist: () => [] });
      if (result.outcome !== 'ok') throw new Error(`vault note failed: ${JSON.stringify(result)}`);
      const note = readFileSync(join(vault, '40. Project/엘라누스 릴리스/0.x/0.2/엘라누스 v0.2.14 (2026-10-05).md'), 'utf8');
      if (!note.includes('### 하니스 (1건)\n\n- 하니스 검증 개선 (#1)')) throw new Error('cutoff manifest entry missing');
      if (!note.includes('### 지식·교훈 (1건)\n\n- 지식 교훈 축적 (#2)')) throw new Error('unrelated PR entry missing');
      const graph = yaml(readFileSync(join(repo, 'graphs/release/release-loop.yaml'), 'utf8')) as { nodes: Array<{ id: string; recipe?: string }>; edges: Array<{ from: string; map: Record<string, string> }> };
      const recipes = yaml(readFileSync(join(repo, 'graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string }>;
      if (graph.nodes.find(n => n.id === 'vault-note')?.recipe !== 'cmd:vault-note' || recipes['vault-note']?.command !== 'bun scripts/release-loop/vault-note-node.ts') throw new Error('vault recipe unavailable');
      for (const outcome of ['ok', 'fail', 'error']) {
        if (graph.edges.find(e => e.from === 'vault-note')?.map[outcome] !== 'release-story' || graph.edges.find(e => e.from === 'release-story')?.map[outcome] !== 'ops-upgrade') throw new Error(`upgrade route missing for ${outcome}`);
      }
      for (const file of ['scripts/release-loop/release-loop-graph.test.ts', 'scripts/release-loop/release-loop-graph-publish.test.ts']) {
        const run = spawnSync(process.execPath, ['test', file, '--test-name-pattern', testName], { cwd: repo, encoding: 'utf8' });
        const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
        if (run.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) throw new Error(`named check failed: ${file}\n${output}`);
      }
      ctx.recorder.event('vault-note.proof', { cutoffRendered: true, unrelatedPrPreserved: true, routeAvailable: true, checksPassed: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), `${id}: proof failed`);
    }
  },
}];
