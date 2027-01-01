import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runDocs } from '../../../../scripts/release-loop/docs-node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-92D0C71B6965852347DF2A32-PROOF',
  title: 'Release graph carries real node outputs',
  async run(ctx) {
    const name = 'real node entrypoints pass commit, candidate and worktree through graph contexts';
    for (const file of ['scripts/release-loop/release-loop-graph.test.ts', 'scripts/release-loop/release-loop-graph-structure.test.ts']) {
      const result = spawnSync(process.execPath, ['test', file, '-t', name], {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot },
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('release-wiring-check', { file, status: result.status });
      if (result.status !== 0 || !output.includes(`(pass) ${name}`) || !output.includes('1 pass') || !output.includes('0 fail')) {
        return { ok: false, diff: `${file}: named check failed: ${output.slice(-3000)}` };
      }
    }
    // A release-docs graph visit must leave an unrelated PR's edited document and page intact.
    const tree = join(ctx.universeRoot, 'pr-worktree');
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(join(tree, 'release/public/docs/releases'), { recursive: true });
    mkdirSync(join(tree, 'website'), { recursive: true });
    mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
    writeFileSync(join(tree, 'release/public/docs/unrelated.md'), 'Author change stays intact.\n');
    writeFileSync(join(tree, 'website/pages.json'), JSON.stringify({ pages: [{ id: 'unrelated', title: 'Author title', source: 'release/public/docs/unrelated.md' }] }));
    writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', in: [{ kind: 'feat', line: 'New release behavior' }], deferred: [], escalate: [] }));
    const docs = runDocs(['--version', '9.9.9', '--base', tree, '--json'], tree, { NODE_ENV: 'test' }, { stateRoot: state });
    if (docs.outcome !== 'ok') return { ok: false, diff: `release docs failed: ${docs.error}` };
    const unrelated = readFileSync(join(tree, 'release/public/docs/unrelated.md'), 'utf8');
    const pages = JSON.parse(readFileSync(join(tree, 'website/pages.json'), 'utf8')) as { pages: Array<{ id: string; title?: string; source?: string }> };
    if (unrelated !== 'Author change stays intact.\n' || !pages.pages.some((page) => page.id === 'unrelated' && page.title === 'Author title' && page.source === 'release/public/docs/unrelated.md')) {
      return { ok: false, diff: 'unrelated PR document or registry entry changed' };
    }
    if (!pages.pages.some((page) => page.id === 'releases/9.9.9')) return { ok: false, diff: 'release page was not registered' };
    ctx.recorder.event('unrelated-pr-preserved', { document: unrelated, registered: true });
    return { ok: true };
  },
}];
