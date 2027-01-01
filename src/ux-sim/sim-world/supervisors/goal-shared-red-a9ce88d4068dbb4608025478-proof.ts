// GOAL-SHARED-RED-A9CE88D4068DBB4608025478-PROOF — Capsule ladder concurrent stays isolated under overlap.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-SHARED-RED-A9CE88D4068DBB4608025478-PROOF';
const UNRELATED = 'unrelated pull request change remains intact';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Capsule ladder concurrent stays isolated under overlap',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'capsule-ladder-proof');
    const setupRepo = (repo: string) => {
      writeFileSync(join(repo, 'unrelated-pr-change.txt'), UNRELATED);
      execFileSync('git', ['-C', repo, 'add', 'unrelated-pr-change.txt']);
      execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
        'commit', '-qm', 'unrelated pull request change']);
    };

    const observed = await ladderScene(root, 'concurrent', false, join(root, 'shared-state'), setupRepo);

    // C1 — two overlapping L2b writers retain separate worktrees and the concurrent check passes.
    const c1 = observed.ok === true && JSON.stringify(observed.counts) === JSON.stringify([1, 0, 0, 2])
      && observed.folders === 2;
    ctx.recorder.event('check', { id: 'C1', passed: c1, counts: observed.counts, folders: observed.folders });
    if (!c1) return simWorldFailure('C1: concurrent capsule ladder did not preserve two independent L2b worktrees', JSON.stringify(observed));

    // E1 — an unrelated change survives the capsule batch untouched.
    const e1 = readFileSync(join(root, 'repo', 'unrelated-pr-change.txt'), 'utf8') === UNRELATED;
    ctx.recorder.event('check', { id: 'E1', passed: e1 });
    if (!e1) return simWorldFailure('E1: unrelated pull request change was not intact', readFileSync(join(root, 'repo', 'unrelated-pr-change.txt'), 'utf8'));

    // U1 — the named concurrent failure is checked through the real fleet batch path.
    const u1 = observed.ok === true && observed.states.every(state => state === 'done')
      && observed.events.filter(event => event.startsWith('L2b/')).length === 2;
    ctx.recorder.event('check', { id: 'U1', passed: u1, states: observed.states, events: observed.events });
    if (!u1) return simWorldFailure('U1: capsule ladder concurrent was not checked after repair', JSON.stringify(observed));

    return { ok: true };
  },
}];
