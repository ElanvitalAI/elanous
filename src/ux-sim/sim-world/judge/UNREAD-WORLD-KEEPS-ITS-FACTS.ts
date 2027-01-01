import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** S: 12-29 — a bad row made one world unreadable. Its 5,591 scenes were taken as changed, and the judge threw away what it had read about 2,200 pull requests.
 *  Ask: one world cannot be read for one round; afterwards the facts are still there, what was read meanwhile is read again, and a scene that is
 *  really gone still counts as a change. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNREAD-WORLD-KEEPS-ITS-FACTS',
  title: 'The facts of a pull request outlive a round in which the world of its scene cannot be read',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'unread-world'); mkdirSync(root, { recursive: true });
    const head = (pr: number) => pr.toString(16).padStart(40, 'a');
    const all = new Map([['LOST-SCENE', 'supervisors'], ['OTHER-SCENE', 'judge'], ['GONE-SCENE', 'judge']]);
    const without = new Map([...all].filter(([, world]) => world !== 'supervisors'));
    const prs: Record<number, string> = { 1: 'LOST-SCENE', 2: 'OTHER-SCENE', 3: 'GONE-SCENE', 4: 'LOST-SCENE' };
    const facts = (pr: number, scenes: string[]): PrFacts => ({ pr, merged: true, landedHead: head(pr), ledgerHead: head(pr), receipt: null, files: ['src/a.ts'], body: `Scene: ${prs[pr]}`,
      scenes, securityFindings: [], binding: null } as unknown as PrFacts);
    const deps = { merged: new Map(Object.keys(prs).map(pr => [Number(pr), 'c'.repeat(40)])), landedHead: head, receipt: () => null, security: () => [], prMeta: () => null, cells: [] } as unknown as CollectorDeps;
    /** One round of the judge: a new process that opens what is saved. */
    const round = (scenes: ReadonlyMap<string, string>, unread: readonly string[], read: Record<number, string[]> = {}) => {
      const cache = signingCache(root, () => 'land', () => {}, { file: join(root, 'sign-cache.json'), epoch: () => 'rules', scenes: () => scenes, unreadWorlds: () => new Set(unread), inactiveRefreshTicks: 100, ruling: () => '' });
      const known = Object.keys(prs).map(Number).filter(pr => cache.tier(pr, deps) === 'reuse');
      for (const [pr, named] of Object.entries(read)) cache.begin(Number(pr))(facts(Number(pr), named), true);
      cache.flush(true);
      return known.join();
    };
    round(all, [], { 1: ['LOST-SCENE'], 2: ['OTHER-SCENE'], 3: ['GONE-SCENE'] });
    const before = round(all, []);
    const during = round(without, ['supervisors'], { 4: [] }); // PR 4 is read while its scene is unknown
    const after = round(all, []);
    // Edge: a world that reads well and no longer has the scene is a change.
    const removed = round(new Map([...all].filter(([id]) => id !== 'GONE-SCENE')), []);
    const seen = { before, during, after, removed };
    ctx.recorder.event('judge.unread-world', seen);
    return before === '1,2,3' && during === '1,2,3' && after === '1,2,3' && removed === '1,2' ? { ok: true }
      : simWorldFailure('facts were lost with a world that could not be read, or kept where the scene is gone', JSON.stringify(seen));
  },
}];
