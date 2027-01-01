// The real lost-test check reads synthetic git trees under the simulation universe.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { lostTest } from '../../../kit/fleet-conductor/lost-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-BCFBDFD7-23998-1-PROOF',
  title: 'A surviving case twin preserves the deleted proof in head',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'proof.git');
    mkdirSync(repo, { recursive: true });
    const git = (args: string[], input?: string, env: Record<string, string> = {}) => execFileSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { input, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    git(['init', '--bare', '-q']);
    const gone = 'src/ux-sim/proof.ts', twin = 'src/ux-sim/PROOF.ts';
    const full = 'expect(a).toBe(1);\nexpect(b).toBe(2);\n', weak = 'expect(a).toBe(1);\n';
    const commit = (name: string, files: Record<string, string>) => {
      const env = { GIT_INDEX_FILE: join(ctx.universeRoot, `${name}.index`) };
      for (const [path, text] of Object.entries(files)) git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], text)},${path}`], undefined, env);
      return git(['commit-tree', git(['write-tree'], undefined, env), '-m', name]);
    };
    const show = (rev: string, path: string): string | null => { try { return execFileSync('git', ['-C', repo, 'show', `${rev}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
    const names = (rev: string, dir: string) => git(['ls-tree', '--name-only', '-z', rev, ...(dir ? ['--', `${dir}/`] : [])]).split('\0').filter(Boolean);
    const base = commit('base', {}), from = commit('from', { [gone]: full });
    const mainWeak = commit('main-weak', { [twin]: weak }), mainFull = commit('main-full', { [twin]: full });
    const headFull = commit('head-full', { [twin]: full }), headWeak = commit('head-weak', { [twin]: weak }), headMissing = commit('head-missing', {});
    const ask = (main: string, head: string) => lostTest(show, { from, head, main, base }, [gone], names);
    assert.equal(ask(mainWeak, headFull), null, 'C1: restored head assertion is accepted');
    assert.equal(ask(mainWeak, headWeak), `a test that is gone: ${gone} (main has ${twin}, and it does not ask: expect(b).toBe(2);)`, 'E1: missing assertion is refused');
    assert.equal(ask(mainFull, headWeak), `a test that is gone: ${gone} (main has ${twin}, and it does not ask: expect(b).toBe(2);)`, 'head cannot weaken main twin');
    assert.equal(ask(mainFull, headMissing), `a test that is gone: ${gone} (main has ${twin}, but head is missing it)`, 'head cannot delete twin');
    assert.equal(ask(base, headFull), `a test that is gone: ${gone}`, 'no eligible main twin is refused');
    ctx.recorder.event('head-twin-checked', { restored: true, weakerRefused: true, missingRefused: true });
    return { ok: true };
  },
}];
