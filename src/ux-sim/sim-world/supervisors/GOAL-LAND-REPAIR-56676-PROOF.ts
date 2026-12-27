import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadRxLeverPolicy, subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as replay2612250536 } from './heal-fix-run-doctor-subcoord-stalled-2612250536.js';

const REPO = resolve(import.meta.dir, '../../../..');
const CELL = 'HEAL-FIX-RUN-DOCTOR-SUBCOORD-STALLED-2612250536';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56676-PROOF',
  title: 'Preserve 2612250536 JUDGE-BUTLER replay, scope subcoord-stalled rests by organ and canonical sub alias, clear proof-only via product line, and land #56676 on a same-head green receipt',
  async run(ctx) {
    const prior = await replay2612250536[0]!.run(ctx);
    if (!prior.ok) return prior;

    // 1. Canonical alias sharing on tc: after JUDGE-BUTLER fails 3 relaunches in replay2612250536,
    //    its canonical REVIEW-LOOP row must share that rest (carded immediately, never pulled a 4th time).
    const start = Date.parse('2026-12-25T05:36:00.000Z');
    const now = (m: number) => new Date(start + m * 60_000);
    const tcFile = prescriptionsPath(ctx.universeRoot, 'tc');
    const ledger = loadElanLedgerPolicy();
    const aliasRow = rxRow(
      {
        id: 'tc:subcoord:stalled:REVIEW-LOOP@2026-12-25T05:40:00.000Z',
        elan: 'TC',
        kpi: 'subcoord_silent:REVIEW-LOOP',
        symptom: 'canonical alias of JUDGE-BUTLER still silent',
        actor: 'RUN-DOCTOR',
        door: 'relaunch REVIEW-LOOP',
        due: now(120).toISOString(),
        verify: 'subcoord_silent:REVIEW-LOOP <= 0',
        succession: ['TC'],
      },
      now(4),
      ledger,
    );
    appendRx(tcFile, [aliasRow]);
    const aliasCalls: string[] = [];
    const aliasResult = subRxTick({
      stateRoot: ctx.universeRoot,
      actor: 'RUN-DOCTOR',
      now: now(4),
      organIds: ['tc'],
      repair: () => 'REPAIR-REVIEW-LOOP',
      levers: {
        relaunch: r => {
          aliasCalls.push(r.kpi);
          return { ok: false, why: 'registry refused' };
        },
      },
    });
    const aliasAfter = readRx(tcFile).find(r => r.id === aliasRow.id);
    if (aliasCalls.length !== 0 || aliasAfter?.status !== 'carded') {
      return simWorldFailure(
        JSON.stringify({ aliasCalls, aliasAfter, aliasResult }),
        'Canonical alias REVIEW-LOOP bypassed JUDGE-BUTLER 3-fail rest cap',
      );
    }

    // 2. Organ-scoped isolation: on a non-tc organ, 3 relaunch failures on one stalled sub
    //    must not stop relaunches of an unaffected sub on the same organ.
    const opRoot = join(ctx.universeRoot, 'non-tc-organ');
    const opFile = prescriptionsPath(opRoot, 'op');
    const opPolicy = { ...loadRxLeverPolicy(), organ: 'op' };
    const opButler = rxRow(
      {
        id: 'op:subcoord:stalled:JUDGE-BUTLER@2026-12-25T05:36:00.000Z',
        elan: 'OP',
        kpi: 'subcoord_silent:JUDGE-BUTLER',
        symptom: 'op sub stalled',
        actor: 'RUN-DOCTOR',
        door: 'relaunch JUDGE-BUTLER',
        due: now(120).toISOString(),
        verify: 'subcoord_silent:JUDGE-BUTLER <= 0',
        succession: ['OP'],
      },
      now(0),
      ledger,
    );
    appendRx(opFile, [opButler]);
    const opCalls: string[] = [];
    const opTick = (m: number) =>
      subRxTick({
        stateRoot: opRoot,
        actor: 'RUN-DOCTOR',
        now: now(m),
        organIds: ['op'],
        policy: opPolicy,
        authority: () => ({ owner: 'RUN-DOCTOR', perHourMax: 10 }),
        repair: () => 'REPAIR-OP-BUTLER',
        levers: {
          relaunch: r => {
            opCalls.push(r.kpi);
            return r.kpi === 'subcoord_silent:JUDGE-BUTLER'
              ? { ok: false, why: 'registry refused' }
              : { ok: true, why: 'queued' };
          },
        },
      });
    opTick(0);
    opTick(1);
    opTick(2);
    const opOther = rxRow(
      {
        id: 'op:subcoord:stalled:GATE-DESK@2026-12-25T05:36:00.000Z',
        elan: 'OP',
        kpi: 'subcoord_silent:GATE-DESK',
        symptom: 'unaffected op sub stalled',
        actor: 'RUN-DOCTOR',
        door: 'relaunch GATE-DESK',
        due: now(120).toISOString(),
        verify: 'subcoord_silent:GATE-DESK <= 0',
        succession: ['OP'],
      },
      now(0),
      ledger,
    );
    appendRx(opFile, [opOther]);
    const opResult = opTick(3);
    const opRows = readRx(opFile);
    if (
      JSON.stringify(opCalls) !==
        JSON.stringify([
          'subcoord_silent:JUDGE-BUTLER',
          'subcoord_silent:JUDGE-BUTLER',
          'subcoord_silent:JUDGE-BUTLER',
          'subcoord_silent:GATE-DESK',
        ]) ||
      opRows.find(r => r.id === opButler.id)?.status !== 'carded' ||
      opRows.find(r => r.id === opOther.id)?.status !== 'done'
    ) {
      return simWorldFailure(
        JSON.stringify({ opCalls, opRows, opResult }),
        'Non-tc organ stalled sub relaunch blocked an unaffected sub',
      );
    }

    const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
    const testOnlyFiles = [
      { path: 'src/ux-sim/sim-world/supervisors/heal-fix-run-doctor-subcoord-stalled-2612250536.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/supervisors/heal-fix-run-doctor-subcoord-stalled-2612250536.json', removed: '0' },
      { path: 'src/ux-sim/worlds/packs/supervisors/heal-fix-run-doctor-subcoord-stalled-2612250536.yaml', removed: '0' },
      { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56676-PROOF.ts', removed: '0' },
      { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56676-PROOF.test.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-56676-proof.json', removed: '0' },
      { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-56676-proof.yaml', removed: '0' },
    ];
    const prFiles = [...testOnlyFiles, { path: 'src/kit/elan-organ/rx-sub-hook.ts', removed: '2' }];
    const baseFacts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: '',
      names: [CELL],
      cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
    };

    const refused = proofOnly(testOnlyFiles, baseFacts);
    const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
      return simWorldFailure(JSON.stringify(refused), 'Expected test-only PR #56676 without declaration to trigger proof-only refusal');
    }

    const clearedProduct = proofOnly(prFiles, baseFacts);
    if (clearedProduct !== null) {
      return simWorldFailure(JSON.stringify(clearedProduct), 'Expected PR #56676 with product repair in rx-sub-hook.ts to clear proof-only without editing PR body');
    }

    const clearedBody = proofOnly(testOnlyFiles, {
      ...baseFacts,
      body: 'Changes: tests only — rx-sub-hook per-sub isolation already landed in #56107; this PR adds JUDGE-BUTLER replay coverage.',
    });
    if (clearedBody !== null) {
      return simWorldFailure(JSON.stringify(clearedBody), 'Expected PR #56676 with Changes: tests only declaration to clear proof-only');
    }

    const clearedExempt = proofOnly(testOnlyFiles, {
      ...baseFacts,
      names: [CELL, 'FU-MAIN-CFB501E9C98B6CFCA978-6724'],
    });
    if (clearedExempt !== null) {
      return simWorldFailure(JSON.stringify(clearedExempt), 'Expected PR #56676 referencing FU-MAIN-* to clear proof-only');
    }

    const head = 'e'.repeat(40);
    const pr: PrInfo = {
      number: 56676,
      head,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'Repair PR #56676',
      author: 'fixture',
      files: prFiles.map(f => f.path),
    };
    const green: Receipt = {
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      head,
      host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56676-PROOF.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];
    for (const [name, receipt] of [
      ['missing', null],
      ['stale', { ...green, head: 'f'.repeat(40) }],
      ['failed', { ...green, focusedExit: 1 }],
      ['green', green],
    ] as const) {
      const stateRoot = join(ctx.universeRoot, 'pr-56676', name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot,
        now: () => new Date('2026-12-25T07:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: r => (r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }),
        security: () => [],
        land: async () => {
          attempts.push(name);
          return { rc: 0, text: '' };
        },
        post: () => {},
        record: () => {},
      });
      if (result.error) return simWorldFailure(result.error, `${name} tick failed`);
    }
    if (attempts.join(',') !== 'green') {
      return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land PR #56676');
    }

    ctx.recorder.event('land.repair.56676.proof', {
      attempts,
      refused: refused.cell,
      clearedProduct: clearedProduct === null,
      clearedBody: clearedBody === null,
      clearedExempt: clearedExempt === null,
      aliasCarded: aliasAfter.status,
      opCalls,
    });
    return { ok: true };
  },
}];
