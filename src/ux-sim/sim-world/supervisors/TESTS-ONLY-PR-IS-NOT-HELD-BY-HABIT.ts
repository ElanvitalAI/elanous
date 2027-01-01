import { join } from 'node:path';
import { runHandDoor } from '../../../kit/grid/green-hands-live.js';
import { runGreenHands, type HandsPorts } from '../../../kit/grid/green-hands.js';
import { holdForReader, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { ChangedFile } from '../../../kit/reader-hold/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TESTS-ONLY-PR-IS-NOT-HELD-BY-HABIT',
  title: 'A reader follows the change, not the card',
  async run(ctx) {
    const errors: string[] = [];
    const scene: ChangedFile[] = [{ path: 'src/ux-sim/sim-world/supervisors/new.ts', patch: '@@ -0,0 +1 @@\n+scene' }];
    const removed: ChangedFile[] = [{ path: 'tests/payment.test.ts', patch: '@@ -12,2 +12 @@\n-  expect(payment).toBe(10);\n+  // removed\n }' }];
    const facts = new Map<number, ChangedFile[] | null>([[1, scene], [2, removed], [3, scene], [4, null]]);
    const held = new Map<number, string>(); let reads = 0;
    const changed = (pr: number) => { reads++; return facts.get(pr) ?? null; };
    const hold = (pr: number, reason: string) => { if (!held.has(pr)) held.set(pr, reason); };
    const check = (ok: boolean, what: string) => { if (!ok) errors.push(what); };
    const now = new Date('2026-12-26T12:00:00Z');
    const goals = Object.fromEntries([1, 2, 3, 4].map(pr => [`g${pr}`, { id: `g${pr}`, pr, goal: pr === 1 ? 'ordinary goal' : pr === 2 ? 'Read first: DIRECTOR — tests/payment.test.ts:12' : pr === 3 ? 'Read first: DIRECTOR — requested by the owner' : 'Read first: DIRECTOR', at: now.toISOString() }]));
    const deps = { dir: join(ctx.universeRoot, 'conductor'), now, runId: 'scene', ports: { holdPr: hold } } as unknown as ConductorDeps;
    const ledger = { goals } as unknown as Parameters<typeof holdForReader>[1];
    // The green door reads the change; the conductor holds what a goal's «Read first» says, whatever changed.
    for (const pr of [1, 2, 3, 4]) {
      const result = await runHandDoor({ root: ctx.universeRoot, main: 'main', goal: { id: `h${pr}`, kind: 'hold', cells: ['sensitive'], promises: {}, at: 0, prs: [pr] }, cards: [], texts: [], minutes: 1 }, {
        changed, hold, run: () => { throw new Error('unexpected command'); }, reader: async () => null,
      });
      check(pr !== 4 || Boolean(result.cut), 'unread green door must retry');
    }
    check(!held.has(1) && !held.has(3), 'scene-only green door held');
    check(held.get(2)?.includes('tests/payment.test.ts:12') === true, 'green door did not name removed line');
    check(held.get(4)?.includes('could not be read') === true, 'green door did not hold unread');
    // Clear observations to independently test the conductor door.
    held.clear(); holdForReader(deps, ledger);
    check(!held.has(1), 'conductor held scene-only legacy goal');
    check(held.get(2)?.includes('tests/payment.test.ts:12') === true, 'conductor did not name removed line');
    check(held.get(3)?.includes('requested by the owner') === true, 'explicit reader reason lost');
    check(held.has(4), 'conductor did not hold unread');
    const count = reads; facts.set(4, scene);
    await runHandDoor({ root: ctx.universeRoot, main: 'main', goal: { id: 'retry', kind: 'hold', cells: [], promises: {}, at: 0, prs: [4] }, cards: [], texts: [], minutes: 1 }, { changed, hold, run: () => { throw new Error('unexpected command'); }, reader: async () => null });
    holdForReader(deps, ledger);
    check(reads > count, 'unread files were not read again');
    check(held.has(4), 'existing unread hold was taken off');
    // Independent table: only scene changes pass; three lost protections and product work are held.
    const cases = [
      { pr: 11, files: [{ path: 'src/ux-sim/sim-world/supervisors/a.ts', patch: '@@ -0,0 +1 @@\n+scene' }, { path: 'src/ux-sim/worlds/packs/supervisors/a.yaml', patch: '@@ -0,0 +1 @@\n+scene' }, { path: 'src/ux-sim/worlds/expect/supervisors/a.json', patch: '@@ -0,0 +1 @@\n+scene' }], reason: '' },
      { pr: 12, files: [{ path: 'src/ux-sim/worlds/packs/supervisors/a.yaml', patch: '@@ -12 +12 @@\n-permission denied\n+allowed' }], reason: 'src/ux-sim/worlds/packs/supervisors/a.yaml:12' },
      { pr: 13, files: [{ path: 'src/ux-sim/worlds/expect/supervisors/a.json', patch: '@@ -13 +13 @@\n-secret rejected\n+allowed' }], reason: 'src/ux-sim/worlds/expect/supervisors/a.json:13' },
      { pr: 14, files: [{ path: 'test/fixtures/a.json', patch: '@@ -14 +14 @@\n-deletion denied\n+allowed' }], reason: 'test/fixtures/a.json:14' },
      { pr: 15, files: [{ path: 'src/product.ts', patch: '@@ -1 +1 @@\n-old\n+new' }], reason: 'src/product.ts' },
    ];
    held.clear();
    for (const row of cases) {
      await runHandDoor({ root: ctx.universeRoot, main: 'main', goal: { id: `h${row.pr}`, kind: 'hold', cells: [], promises: {}, at: 0, prs: [row.pr] }, cards: [], texts: [], minutes: 1 }, { changed: () => row.files, hold, run: () => { throw new Error('unexpected command'); }, reader: async () => null });
      check(row.reason ? held.get(row.pr)?.includes(row.reason) === true : !held.has(row.pr), `PR ${row.pr} unexpected hold: ${held.get(row.pr)}`);
    }
    // The scheduler, not a fabricated hold goal, decides whether each product PR enters the door.
    for (const sensitive of [false, true]) {
      const started: string[] = [];
      const product = { path: 'src/product.ts', patch: '@@ -1 +1 @@\n-old\n+new' };
      const card = { cell: 'C1', promise: 'p', organ: 'x', sensitive, verdict: 'rebuild', depth: 'D1', at: [], why: '', next: '', when: 1 };
      const ports: HandsPorts = { now: () => 100, cards: () => [card], promise: () => 'p', elsewhere: () => [], start: g => { started.push(g.kind); }, said: () => ({ run: 'run' }), asked: () => ({ state: 'done', pr: 16, why: '' }), landed: () => false, text: () => [], drop: () => [], stands: () => true };
      const policy = { goals: 1, round: 1, cells: 1, shared: 2, readFirst: 1, read: 0, doorMs: 1000, landMs: 1000 };
      const root = join(ctx.universeRoot, `product-${sensitive}`);
      for (let i = 0; i < 4; i++) await runGreenHands(root, ports, policy);
      check(started.join(',') === (sensitive ? 'product,hold' : 'product'), `product sensitive=${sensitive}: ${started.join(',')}`);
      if (started.includes('hold')) await runHandDoor({ root, main: 'main', goal: { id: 'product-hold', kind: 'hold', cells: [], promises: {}, at: 0, prs: [16] }, cards: [], texts: [], minutes: 1 }, { changed: () => [product], hold, run: () => { throw new Error('unexpected command'); }, reader: async () => null });
      check(sensitive ? held.get(16)?.includes('src/product.ts') === true : !held.has(16), `product sensitive=${sensitive} hold: ${held.get(16)}`);
      held.delete(16);
    }
    return errors.length ? { ok: false, reason: 'reader decision', diff: errors.join('\n') } : { ok: true };
  },
}];
