import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { runSmartMergeGraph, smartMergeHandlers, type SmartMergeBoundaries } from '../../../land-graph/smart-merge/body.js';
import { kitKnownPatterns, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { boundaries, cloneLand, envOf, makeWorld } from '../land/smart-merge-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export async function exerciseGuard(universe: string, name: string, baseText: string, prText: string, mainText: string, resultText: string) {
  const root = join(universe, name); mkdirSync(root, { recursive: true });
  const repo = join(root, 'repo'); const remote = join(root, 'origin.git');
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  run(root, 'init', '--bare', '-b', 'main', remote); run(root, 'clone', remote, repo);
  const git = (...args: string[]) => run(repo, ...args);
  git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@localhost');
  const commit = (text: string) => { writeFileSync(join(repo, 'assertion.test.ts'), text + '\n'); git('add', '.'); git('commit', '--allow-empty', '-m', 'change'); return git('rev-parse', 'HEAD'); };
  const base = commit(baseText); git('switch', '-c', 'topic'); const head = commit(prText); git('push', 'origin', 'topic');
  git('switch', 'main'); const main = commit(mainText); git('push', 'origin', 'main');
  git('switch', '-c', 'result', head); commit(resultText);
  const state = { target: { ok: true as const, pr: 1, head, branch: 'topic', body: '' }, worktree: repo, git: gitAt(repo), main, ownBase: base,
    state: 'conflict' as const, conflicted: ['assertion.test.ts'], headMarkers: [], shared: [], resolutions: [{ path: 'assertion.test.ts', type: 'llm', ok: true }],
    llmTries: 99, mainMoves: 0, moved: 0, checks: 'green' as const, checksDetail: '', outcome: 'unstarted' as const, intent: '', intentFrom: [], unresolved: [], ownerAsked: false, fixupTried: false };
  const policy = loadSmartMergeGraphPolicy(); policy.verify.staleBase = false;
  const handlers = smartMergeHandlers(1, { repo, remote: 'origin', mainBranch: 'main', landDir: join(root, 'land'), ...kitKnownPatterns() }, {
    resolvePr: async () => state.target, brain: () => null, checks: async () => ({ verdict: 'green', detail: 'green' }),
    exec: () => { throw Error('unexpected'); }, card: () => { throw Error('unexpected'); }, lesson: () => {}, now: Date.now,
  }, policy, state);
  const verification = await handlers['smart-merge-verify']!({} as never);
  return { verification, state, remoteHead: run(remote, 'rev-parse', 'topic'), head };
}

export async function exerciseSameLineCombine(ctx: SimWorldScenarioContext, name: string, combinedText: string, more: Partial<SmartMergeBoundaries> = {}, theirs = 'const x = 1; // 설명', sides = { base: 'const x = 1;', own: 'const x = 2;' }) {
  const w = makeWorld(ctx, name);
  const branch = 'pr/same-line';
  w.write('shared.ts', `${sides.base}\n`); w.commit('base'); w.push('main');
  w.branch(branch, 'main');
  w.write('shared.ts', `${sides.own}\n`);
  const head = w.commit('pr change'); w.push(branch);
  w.branch('main', 'main');
  w.write('shared.ts', `${theirs}\n`);
  w.commit('main comment'); w.push('main');
  cloneLand(w);
  const policy = loadSmartMergeGraphPolicy();
  policy.verify.staleBase = false;
  const { b } = boundaries(w, { 1: branch }, {
    brain: () => async () => `${combinedText}\n`,
  });
  const env = { ...envOf(w), pushToPr: true };
  const result = await runSmartMergeGraph(1, env, { ...b, ...more }, policy, { root: join(w.root, 'runs') });
  return { result, remoteHead: w.remoteHead(branch), head };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMART-MERGE-REVERT-GUARD', title: 'Smart merge refuses lost additions',
  async run(ctx) {
    const bad = await exerciseGuard(ctx.universeRoot, '49003', 'expect(value).toBe(oldValue);', 'expect(value).toBe(prValue);', 'expect(value).toBe(mainValue);', 'expect(value).toBe(mainValue);');
    const unrelated = await exerciseGuard(
      ctx.universeRoot,
      'unrelated',
      'const actual = prValue;\nexpect(value).toBe(oldValue);',
      'const actual = prValue;\nexpect(value).toBe(prValue);',
      'const actual = prValue;\nexpect(value).toBe(mainValue);',
      'const actual = prValue;\nexpect(value).toBe(mainValue);',
    );
    const joined = await exerciseGuard(ctx.universeRoot, '50407', 'oldValue();', 'prValue();', 'mainValue();', 'prValue(); mainValue();');
    const combined = await exerciseSameLineCombine(ctx, 'same-line-combine', 'const x = 2; // 설명');
    const ok = JSON.stringify(bad.verification).includes('revert-suspect')
      && bad.remoteHead === bad.head
      && JSON.stringify(unrelated.verification).includes('revert-suspect')
      && unrelated.remoteHead === unrelated.head
      && JSON.stringify(joined.verification).includes('green')
      && combined.result.outcome === 'merged'
      && combined.remoteHead !== combined.head;
    ctx.recorder.event('revert-guard', { bad: bad.verification, unrelated: unrelated.verification, joined: joined.verification, combined: { outcome: combined.result.outcome, cls: combined.result.cls, detail: combined.result.detail } });
    return ok ? { ok: true } : { ok: false, reason: 'lost addition was not refused or valid combination was rejected', diff: JSON.stringify({ bad: bad.verification, unrelated: unrelated.verification, joined: joined.verification, combined: { outcome: combined.result.outcome, cls: combined.result.cls, detail: combined.result.detail } }) };
  },
}];
