import { deepStrictEqual, strictEqual, match } from 'node:assert';
import { runTick } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { runBundles, bundlesPending, type BundleDoors } from '../../../land-graph/machine-bundles.js';
import { assessCriterionForSign } from '../../../kit/requirement-judge/sign-decision.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-SIGN-SIM-UNIVERSE-ONLY-PROOF', title: 'Synthetic evidence survives a failed physical check',
  async run(ctx) {
    const root = ctx.universeRoot, id = 'INSTALL-CHECK', now = new Date('2026-12-15T13:25:00Z');
    const cell = { id, title: id, owner: 'OP', status: 'yellow', doneCriterion: 'SimKit sim scene',
      evidence: `E4 sim 층 — runId scene-${ctx.seed} · 칸 ${id} · 명령: eln sim run supervisors/INSTALL · rc 0` };
    const tick = await runTick({ now, cells: [cell], version: '0.4.23', prFacts: new Map(), holds: [], hands: [], blocks: [] }, {
      memory: fileMemory(root), merged: new Set(), readCell: () => cell, freshFacts: () => new Map(),
      sign(_, evidence, __, by, commit) { commit(() => Object.assign(cell, { status: "green", evidence, updatedBy: by.decidedBy })); },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    });
    deepStrictEqual(tick.signed, [id]);
    match(cell.evidence, /grade=sim/);
    const signed = cell.evidence;
    const proof = { kind: 'sim', ref: 'supervisors/INSTALL', status: 'exists' } as const;
    for (const green of [false, true]) {
      const d = await assessCriterionForSign({ cellId: id, criterion: '', evidence: [], settlement: {
        contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: id, proof, security4: 'none' }], edges: [] },
        evidence: { passedProofs: new Set(green ? ['sim:supervisors/INSTALL'] : []), reviewCoreClear: true, securityClear: true },
      } });
      strictEqual(d.sign, green);
    }
    const gate = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, postLand: () => true,
      nowIso: () => now.toISOString(), carries: () => ({ same: false, unmeasured: false, reason: 'changed' }) });
    const pr = { number: 123, head: 'a'.repeat(40), title: id, files: ['scripts/win/install.ps1'] };
    const publications: string[] = [], follow: string[] = [];
    let ready = false;
    const doors: BundleDoors = {
      publish(topic, items) { publications.push([topic, items.length, items[0]?.result ?? 'pending'].join('/')); },
      async measure(_, items) { return ready ? Object.fromEntries(items.map(i => [i.key, 'fail'])) : {}; },
      followUp(topic) { follow.push(topic); },
    };
    for (const hostReady of [false, true]) {
      ready = hostReady;
      strictEqual(gate.admission(pr, null, null).admit, true);
      strictEqual(await runBundles(root, doors), 'done');
    }
    deepStrictEqual(publications, ['windows-install/1/pending', 'windows-install/1/fail']);
    deepStrictEqual(follow, ['windows-install']);
    strictEqual(bundlesPending(root), false);
    strictEqual(cell.evidence, signed);
    strictEqual(cell.status, 'green');
    ctx.recorder.event('machine.follow-up', { publications, follow, status: cell.status });
    return { ok: true };
  },
}];
