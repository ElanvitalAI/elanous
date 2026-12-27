import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as documentScenes } from './B9-DOC-GOAL-DONE-NEEDS-ENVELOPE.js';

// The receipt and PR below are simulated; they do not establish a live pregate or a real landing.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52012-PROOF',
  title: 'Document envelopes and fresh main survive the merge; landing requires a green same-head receipt',
  async run(ctx) {
    for (const id of ['B9-DOC-GOAL-DONE-NEEDS-ENVELOPE-1', 'B9-DOC-GOAL-DONE-NEEDS-ENVELOPE-2']) {
      const scene = documentScenes.find(s => s.id === id);
      if (!scene) return simWorldFailure(id, 'Document envelope scene is missing');
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return outcome;
    }
    const fresh = await capsuleScene(join(ctx.universeRoot, 'fresh-main'), false, undefined, false, {});
    if (fresh.newest === fresh.originalBase || fresh.mainReads !== 1 || fresh.bases.length !== 1 || fresh.bases[0] !== fresh.newest)
      return simWorldFailure(JSON.stringify({ newest: fresh.newest, original: fresh.originalBase, reads: fresh.mainReads, bases: fresh.bases }), 'Capsule did not start at fresh main');
    const failed = await capsuleScene(join(ctx.universeRoot, 'failed-main'), false, undefined, false, { failFetch: true });
    if (failed.mainReads !== 1 || failed.bases.length !== 0 || failed.result.envelopes.some(e => e.state === 'done'))
      return simWorldFailure(JSON.stringify({ reads: failed.mainReads, bases: failed.bases, envelopes: failed.result.envelopes }), 'Unreadable main must not start or complete a capsule');

    const head = 'a'.repeat(40), oldHead = '2d7221b931aec997d1ea8fa0bb259fe432ec64db';
    const pr: PrInfo = { number: 52012, head, base: 'main', state: 'OPEN', draft: false, title: 'document envelope repair', author: 'fixture', files: ['src/worker/fleet-child-harness.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/worker/fleet-subagent-capsule.test.ts'] };
    const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; older: string | null; pass: number; fail: number; action: string; cls: string | undefined }> = [
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, pass: 1, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'new-main-red', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, pass: 1, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: oldHead, pass: 1, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'green', receipt: green, older: null, pass: 1, fail: 0, action: 'land', cls: undefined },
    ];
    for (const row of cases) {
      const reads: string[] = [], lands: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push(`${number}@${wanted}`); return number === 52012 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: row.pass, fail: row.fail }), security: () => [],
        land: async (candidate, evidence) => { lands.push(`${candidate.number}@${evidence.head}`); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps), decision = tick.decisions[0];
      const expectedLands = row.name === 'green' ? [`52012@${head}`] : [];
      if (tick.error || tick.decisions.length !== 1 || decision?.head !== head || decision.action !== row.action || decision.cls !== row.cls || !reads.includes(`52012@${head}`) || JSON.stringify(lands) !== JSON.stringify(expectedLands))
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: tick.error, reads, lands }), 'Landing tick produced an unexpected decision');
      ctx.recorder.event('land.repair.52012', { case: row.name, action: decision.action, cls: decision.cls, lands });
    }
    return { ok: true };
  },
}];
