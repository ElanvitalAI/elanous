import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { refuseProductionLedgerWriteInTest } from '../../../harness/ledger-write-guard.js';
import { notePreparation, preparations, stuckKinds } from '../../../res-graphs/stuck-preparation.js';
import type { SimWorldRecorder, SimWorldScenarioContext } from '../types.js';
import { mainScenarios, simWorldScenarios as proofScenarios } from './GOAL-LAND-REPAIR-61740-PROOF.js';
import { simWorldScenarios } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const WORLDS_ROOT = join(REPO_ROOT, 'src/ux-sim/worlds');

function makeTempDir(prefix: string): string {
  const base = refuseProductionLedgerWriteInTest(tmpdir(), 'resource-ledger') && process.platform !== 'win32' ? '/tmp' : tmpdir();
  return mkdtempSync(join(base, prefix));
}

function makeContext(universeRoot: string, scenarioId: string) {
  const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  const recorder: SimWorldRecorder = {
    event(kind, data) {
      events.push({ kind, data });
    },
    step() {},
    seam() {},
    onNodeEntry() {},
    onProgress() {},
    nodeLifecycle() {},
    wrapSeams<T extends object>(seams: T) {
      return seams;
    },
    wrapClaimStore(store) {
      return store;
    },
    finalize() {
      return { ok: true, dir: universeRoot };
    },
  };
  const ctx: SimWorldScenarioContext = {
    world: 'supervisors',
    scenarioId,
    seed: 1,
    engine: 'legacy',
    universeRoot,
    recorder,
    readProduct() {
      return '';
    },
    random: () => 0.5,
    device() {
      throw new Error('unused');
    },
  };
  return { ctx, events };
}

describe('SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1 & GOAL-LAND-REPAIR-61740-PROOF', () => {
  test('registers both scenarios in supervisors pack with green expect entries', () => {
    const basePack = parseYaml(
      readFileSync(join(WORLDS_ROOT, 'packs/supervisors/spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.yaml'), 'utf8'),
    ) as { world: string; scenarios: Array<{ id: string; module: string }> };
    expect(basePack.world).toBe('supervisors');
    expect(basePack.scenarios).toEqual([
      {
        id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1',
        module: 'src/ux-sim/sim-world/supervisors/spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.ts',
      },
    ]);

    const proofPack = parseYaml(
      readFileSync(join(WORLDS_ROOT, 'packs/supervisors/GOAL-LAND-REPAIR-61740-PROOF.yaml'), 'utf8'),
    ) as { world: string; scenarios: Array<{ id: string; module: string }> };
    expect(proofPack.world).toBe('supervisors');
    expect(proofPack.scenarios).toEqual([
      {
        id: 'GOAL-LAND-REPAIR-61740-PROOF',
        module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-61740-PROOF.ts',
      },
    ]);

    const baseExpect = JSON.parse(
      readFileSync(join(WORLDS_ROOT, 'expect/supervisors/spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.json'), 'utf8'),
    ) as { entries: Record<string, { expect: string }> };
    expect(baseExpect.entries['supervisors/SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1']?.expect).toBe('green');

    const proofExpect = JSON.parse(
      readFileSync(join(WORLDS_ROOT, 'expect/supervisors/GOAL-LAND-REPAIR-61740-PROOF.json'), 'utf8'),
    ) as { entries: Record<string, { expect: string }> };
    expect(proofExpect.entries['supervisors/GOAL-LAND-REPAIR-61740-PROOF']?.expect).toBe('green');
  });

  test('runs GOAL-LAND-REPAIR-61740-PROOF through real product preparation and recovery functions', async () => {
    const root = makeTempDir('spot-stuck-61740-test-');
    try {
      const { ctx, events } = makeContext(root, 'GOAL-LAND-REPAIR-61740-PROOF');
      expect(simWorldScenarios[0]?.id).toBe('SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1');
      const outcome = await proofScenarios[0]!.run(ctx);
      expect(outcome).toEqual({ ok: true });

      const retry = events.find(e => e.kind === 'fresh-recovery')?.data;
      expect(retry?.brainQueries).toBe(2);
      expect(retry?.thinkCalls).toBe(1);
      expect(retry?.ready).toMatchObject({ repaired: expect.arrayContaining([expect.objectContaining({ step: 'think', code: 'no-brain' })]), gaveUp: [] });
      expect(events.find(e => e.kind === 'think-retry')?.data).toEqual({ outcomes: ['repair', 'ok'] });
      const summary = events.find(e => e.kind === 'spot-stuck-think-no-answer-dd0e44-rest-w2')?.data;
      expect(summary).toEqual({
        priorStuckDetected: true,
        prepareReady: true,
        prepareRolesKept: true,
        prepareNoGaveUp: true,
        prepareBrainRetried: true,
        prepareThinkRetryGraph: true,
        prepareThinkRan: true,
        prepareNoForbidden: true,
        stuckCleared: true,
        recoverySalvaged: true,
        recoveryNoFailed: true,
        recoveryWorkerReady: true,
        recoveryHostReady: true,
        recoveryThinkRan: true,
        recoveryNoForbidden: true,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('runs the preparation and recovery scenario with an absent nested universe root', async () => {
    const root = makeTempDir('spot-stuck-nested-');
    try {
      const { ctx, events } = makeContext(join(root, 'missing', 'previous'), 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1');
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.find(e => e.kind === 'spot-stuck-think-no-answer-dd0e44-rest-w2')?.data).toMatchObject({ prepareBrainRetried: true, recoveryWorkerReady: true });
      expect(events.find(e => e.kind === 'think-retry')?.data).toEqual({ outcomes: ['repair', 'ok'] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000); // source: #66810

  test('main scenario records the recovered think graph', async () => {
    const root = makeTempDir('spot-stuck-main-');
    try {
      const { ctx, events } = makeContext(root, 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1');
      expect(await mainScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.find(e => e.kind === 'fresh-recovery')?.data).toMatchObject({ brainQueries: 2, thinkCalls: 1 });
      expect(events.find(e => e.kind === 'think-retry')?.data).toEqual({ outcomes: ['repair', 'ok'] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('stuckKinds detects repeated think no-answer stops and clears only after ready preparation', () => {
    const root = makeTempDir('spot-stuck-61740-edge-');
    try {
      mkdirSync(root, { recursive: true });
      const t0 = Date.parse('2026-12-23T01:00:00Z');
      notePreparation(root, {
        host: 'spot-gcp-edge-1',
        kind: 'gcp/elanous-hq-golden',
        prep: 'prep-v1',
        at: new Date(t0).toISOString(),
        exit: 'limited',
        gaveUp: [{ step: 'think', code: 'no-answer', why: 'relay: unreachable' }],
      });
      notePreparation(root, {
        host: 'spot-gcp-edge-2',
        kind: 'gcp/elanous-hq-golden',
        prep: 'prep-v1',
        at: new Date(t0 + 60_000).toISOString(),
        exit: 'limited',
        gaveUp: [{ step: 'think', code: 'no-answer', why: 'relay: unreachable' }],
      });
      expect(stuckKinds(preparations(root)).map(k => `${k.step}:${k.code}`)).toEqual(['think:no-answer']);

      notePreparation(root, {
        host: 'spot-gcp-edge-3',
        kind: 'gcp/elanous-hq-golden',
        prep: 'prep-v1',
        at: new Date(t0 + 120_000).toISOString(),
        exit: 'ready',
        gaveUp: [],
      });
      expect(stuckKinds(preparations(root))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
