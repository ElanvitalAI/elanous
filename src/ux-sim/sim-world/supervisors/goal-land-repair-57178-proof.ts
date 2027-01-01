import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 57178;
const OLD_HEAD = '3a54e22a34852cfbea4a2ba65fcc48eb5033a7fb';
const REPAIRED_HEAD = '57178deadbeef'.padEnd(40, 'a');
const CELL = 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-57178-PROOF',
    title: 'PR #57178 repairs apps/pwa/src/components/chat/ChatLayout.tsx, keeps FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1, and clears proofOnly',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const facts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'UX' }],
      };
      const oldPrFiles = [
        { path: 'src/ux-sim/sim-world/desktop/fu-edge-chat-back-to-message-e1-rest-e1.sim.test.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/desktop/fu-edge-chat-back-to-message-e1-rest-e1.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/desktop/fu-edge-chat-back-to-message-e1-rest-e1.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/desktop/fu-edge-chat-back-to-message-e1-rest-e1.yaml', removed: '0' },
      ];
      const repairedPrFiles = [
        ...oldPrFiles,
        { path: 'apps/pwa/src/components/chat/ChatLayout.tsx', removed: '3' },
        { path: 'src/ux-sim/sim-world/supervisors/goal-land-repair-57178-proof.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/goal-land-repair-57178-proof.test.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-57178-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-57178-proof.yaml', removed: '0' },
      ];

      // C1: Old tests-only PR #57178 file set is refused; repaired file set with ChatLayout.tsx passes without changing the PR body.
      const refused = proofOnly(oldPrFiles, facts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'PR #57178 without product repair must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedPrFiles, facts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'PR #57178 with apps/pwa/src/components/chat/ChatLayout.tsx product repair must pass proofOnly');
      }

      // E1: Merged ChatLayout.tsx has no conflict markers and counts the messages of the person as the store does (storedUserNumber).
      const chatLayout = readFileSync(join(REPO, 'apps/pwa/src/components/chat/ChatLayout.tsx'), 'utf8');
      if (/^(?:<<<<<<<|=======|>>>>>>>)/m.test(chatLayout)) {
        return simWorldFailure('conflict-markers-present', 'apps/pwa/src/components/chat/ChatLayout.tsx must not contain conflict markers');
      }
      if (!chatLayout.includes("!selected.text.trim()") || !chatLayout.includes('storedUserNumber(original.messages, snapshot, index)')) {
        return simWorldFailure('missing-chat-layout-guard', 'apps/pwa/src/components/chat/ChatLayout.tsx must leave out empty messages of the person and count the others as the store does');
      }

      // U1: A land tick refuses the old head for proof-only and lands the repaired head once on a green same-head receipt.
      let landCalls = 0;
      const oldLand = await landOwned(
        {
          ledger: () => {},
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => refused,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: OLD_HEAD } as never,
        { checks: 'fast', head: OLD_HEAD } as never,
      );
      const newLand = await landOwned(
        {
          ledger: () => {},
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => cleared,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only head and land repaired head once');
      }

      ctx.recorder.event('land-repair-57178', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
      });
      return { ok: true };
    },
  },
];
