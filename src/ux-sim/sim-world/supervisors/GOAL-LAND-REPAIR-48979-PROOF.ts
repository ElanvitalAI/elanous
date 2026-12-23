import { join } from 'node:path';
import { appendLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48979-PROOF',
  title: 'Train holds duplicate intake until the single-PR landing settles',
  async run(ctx) {
    const root = join(ctx.universeRoot, `claim-${ctx.engine}-${ctx.seed}`);
    const paths: LivePaths = {
      repo: root, tools: root, seatState: root, stateRoot: root,
      ledgerFile: join(root, 'land-graph', 'train.jsonl'), landLock: join(root, 'land.lk'),
      predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
    };
    // Pin reconciliation to the ledger clock so a fresh claim cannot age into an orphan.
    const claim = { pr: 44816, head: 'a'.repeat(40), mode: 'live' } as const;
    const reads: number[] = [];
    const deps: LandDeps = {
      stateRoot: root, mode: 'live', slots: 1, now: () => new Date('2026-12-18T00:00:02Z'),
      prNow: async pr => { reads.push(pr); return null; }, listPrs: async () => [],
      receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 0, fail: 0 }),
      security: () => [], post: () => {}, record: () => {},
      land: async () => { throw new Error('Intake must never land a PR'); },
    };

    appendLedger(root, { ...claim, at: '2026-12-18T00:00:00Z', event: 'landing' });
    const held = await resolveCars([44816, 44816], paths, deps, undefined, () => 'OPEN');
    ctx.recorder.event('train.duplicate-intake', { ...held, reads: [...reads] });
    if (held.cars.length || reads.length || held.skipped.length !== 2 ||
        held.skipped.some(s => s.pr !== 44816 || s.hold?.head !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' ||
          s.why !== 'claimed by the single-PR land graph (landing in flight)')) {
      return { ok: false, reason: 'train-did-not-skip-graph-claimed-pr', diff: JSON.stringify({ held, reads }) };
    }

    appendLedger(root, { ...claim, at: '2026-12-18T00:00:01Z', event: 'landed' });
    const settled = await resolveCars([44816], paths, deps, undefined, () => 'MERGED');
    ctx.recorder.event('train.settled-intake', { ...settled, reads });
    if (settled.cars.length || reads.join(',') !== '44816' || settled.skipped.length !== 1 ||
        settled.skipped[0]?.why !== 'state MERGED') {
      return { ok: false, reason: 'settled-claim-still-held', diff: JSON.stringify({ settled, reads }) };
    }
    const pr: PrInfo = {
      number: 48979, head: 'b'.repeat(40), base: 'main', state: 'OPEN', draft: false,
      title: 'Verify duplicate train intake', author: 'fixture',
      files: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-48979-PROOF.ts'],
    };
    const green: Receipt = {
      head: pr.head, dir: root, rawDir: root, host: 'fixture', focusedExit: 0,
      focused: ['src/land-graph/train/lane-double-claim.sim.test.ts'],
    };
    const cases: [string, Receipt, string, string | undefined][] = [
      ['conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, 'refuse', 'merge-conflict'],
      ['failing', green, 'refuse', 'baseline-failing-focused'],
      ['repaired', green, 'land', undefined],
    ];
    for (const [name, receipt, action, cls] of cases) {
      const tick = await tickLand({
        ...deps, dry: true, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, head) => number === 48979 && head === green.head ? receipt : null,
        focused: () => ({ pass: 1, fail: name === 'failing' ? 1 : 0 }),
      });
      const decision = tick.decisions.find(d => d.pr === 48979 && d.head === pr.head);
      ctx.recorder.event('land.repair.admission', { name, decision });
      if (tick.error || decision?.action !== action || decision.cls !== cls) {
        return { ok: false, reason: 'unexpected-admission', diff: JSON.stringify({ name, decision, error: tick.error }) };
      }
    }
    return { ok: true };
  },
}];
