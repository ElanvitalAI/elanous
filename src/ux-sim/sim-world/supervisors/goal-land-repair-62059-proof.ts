import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { boardCauseCells } from '../../../kit/elan-organ/coordinator-mail.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 62059;
const OLD_HEAD = '0b5f5ecaa109d39f8a413e6d5023c0a722c7b011';
const REPAIRED_HEAD = '62059deadbeef'.padEnd(40, 'a');
const CELL = 'TC-MAIL-481421';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-62059-PROOF',
    title: 'PR #62059 repairs coordinator-mail.ts, keeps TC-MAIL-481421, and clears proofOnly',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const facts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
      };
      const oldPrFiles = [
        { path: 'src/ux-sim/sim-world/supervisors/TC-MAIL-481421.ts', removed: '1' },
      ];
      const repairedPrFiles = [
        ...oldPrFiles,
        { path: 'src/kit/elan-organ/coordinator-mail.ts', removed: '3' },
        { path: 'src/ux-sim/sim-world/supervisors/goal-land-repair-62059-proof.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/goal-land-repair-62059-proof.test.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-62059-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-62059-proof.yaml', removed: '0' },
      ];

      // C1: Old tests-only PR #62059 file set is refused; repaired file set with coordinator-mail.ts clears proofOnly.
      const refused = proofOnly(oldPrFiles, facts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'PR #62059 without product repair must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedPrFiles, facts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'PR #62059 with coordinator-mail.ts repair must pass proofOnly');
      }

      // U1: Land tick refuses the old head for proof-only and lands the repaired head once.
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

      // E1: Real boardCauseCells.join on an isolated board omits leading newline on empty body and is idempotent.
      const boardRoot = join(ctx.universeRoot, 'board-config');
      mkdirSync(boardRoot, { recursive: true });
      setElanousConfigDir(boardRoot);
      try {
        addItem('9.9.9', { id: 'CAUSE-EMPTY-BODY', title: 'Empty body cause cell', owner: 'TC', dispatchKind: 'ops' });
        const firstJoin = boardCauseCells.join('CAUSE-EMPTY-BODY', 'msg:481421', 'TC');
        const secondJoin = boardCauseCells.join('CAUSE-EMPTY-BODY', 'msg:481421', 'TC');
        const thirdJoin = boardCauseCells.join('CAUSE-EMPTY-BODY', 'msg:481422', 'TC');
        const item = listChecklist('9.9.9').items.find(i => i.id === 'CAUSE-EMPTY-BODY');
        assert.equal(firstJoin, 'open');
        assert.equal(secondJoin, 'open');
        assert.equal(thirdJoin, 'open');
        assert.equal(item?.body, 'msg:481421\nmsg:481422');
      } finally {
        resetElanousConfigDir();
      }

      ctx.recorder.event('land-repair-62059', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
      });
      return { ok: true };
    },
  },
];
