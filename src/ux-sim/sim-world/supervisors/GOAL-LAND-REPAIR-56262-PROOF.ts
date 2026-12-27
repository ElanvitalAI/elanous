import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as repair54903 } from './LAND-REPAIR-54903-REST-REMAINING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56262-PROOF',
  title: 'Preserve 54903 repair, clear proof-only with product change in green-chunk.ts, and land #56262 on a same-head green receipt',
  async run(ctx) {
    const prior = await repair54903[0]!.run(ctx);
    if (!prior.ok) return prior;

    const testOnlyFiles = [
      { path: 'src/kit/grid/green-chunk.test.ts', removed: '2' },
      { path: 'src/ux-sim/sim-world/supervisors/LAND-REPAIR-54903-REST-REMAINING.ts', removed: '0' },
      { path: 'src/ux-sim/sim-world/supervisors/LAND-REPAIR-54903-REST-REMAINING.test.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/supervisors/land-repair-54903-rest-remaining.json', removed: '0' },
      { path: 'src/ux-sim/worlds/packs/supervisors/land-repair-54903-rest-remaining.yaml', removed: '0' },
    ];
    const baseFacts: ProofFacts = {
      kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.ts$|^src\/ux-sim\/|^scripts\/ratchets\//]],
      extra: /^tests?\//,
      exemptKinds: ['measure'],
      exemptIds: /^MAIN-RED-/,
      body: '',
      names: ['LAND-REPAIR-54903-REST-REMAINING'],
      cells: [{ id: 'LAND-REPAIR-54903-REST-REMAINING', kind: 'code', owner: 'OP' }],
    };
    const refused = proofOnly(testOnlyFiles, baseFacts);
    if (!refused || !refused.reason.startsWith('proof only: LAND-REPAIR-54903-REST-REMAINING')) {
      return simWorldFailure(JSON.stringify(refused), 'Expected test-only PR #56262 with empty body to trigger proof-only refusal');
    }
    const withProduct = [...testOnlyFiles, { path: 'src/kit/grid/green-chunk.ts', removed: '2' }];
    const accepted = proofOnly(withProduct, baseFacts);
    if (accepted !== null) {
      return simWorldFailure(JSON.stringify(accepted), 'Expected PR #56262 with product change in src/kit/grid/green-chunk.ts to clear proof-only');
    }

    const head = 'c'.repeat(40);
    const pr: PrInfo = {
      number: 56262,
      head,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'Repair PR #56262',
      author: 'fixture',
      files: withProduct.map(f => f.path),
    };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['src/kit/grid/green-chunk.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    for (const [name, receipt] of [['missing', null], ['stale', { ...green, head: 'd'.repeat(40) }], ['failed', { ...green, focusedExit: 1 }], ['green', green]] as const) {
      const stateRoot = join(ctx.universeRoot, 'pr-56262', name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot,
        now: () => new Date('2026-12-25T00:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; },
        post: () => {},
        record: () => {},
      });
      if (result.error) return simWorldFailure(result.error, `${name} tick failed`);
    }
    if (attempts.join(',') !== 'green') {
      return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land PR #56262');
    }
    ctx.recorder.event('land.repair.56262.proof', { attempts, refused: refused.cell, cleared: accepted === null });
    return { ok: true };
  },
}];
