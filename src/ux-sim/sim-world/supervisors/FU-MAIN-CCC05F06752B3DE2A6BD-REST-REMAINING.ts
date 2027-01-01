import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { contractSceneRegistrationKey } from '../../../kit/requirement-judge/contract-evidence.js';
import { simWorldScenes as judgeSimWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const U_SCENE = 'GOAL-JUDGE-REFUSAL-KEY-REGISTRY-FIXTURE-U';
const K_SCENE = 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF';
const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-18T11:00:00.000Z');

const head = (pr: number): string =>
  (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);

const contractOf = (scene: string): GoalContract => ({
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{
    id: 'C1',
    claim: 'the scene passes',
    security4: 'none',
    proof: { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' },
  }],
  edges: [],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-CCC05F06752B3DE2A6BD-REST-REMAINING',
  title: 'Rail registering a contract scene re-judges that cell next tick while registered cells keep carry',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'fu-main-ccc05f06-'));
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      let uRegistered = false;
      const sceneWorlds = (world: string): ReadonlySet<string> | undefined => {
        const set = judgeSimWorldScenes(world);
        return world === 'supervisors' && set && uRegistered ? new Set([...set, U_SCENE]) : set;
      };
      const policies = lintAgentDir(
        join(REPO, 'graphs', 'loop-agents', 'judge-butler'),
        { triggersDir: join(REPO, 'graphs', 'triggers') },
      ).compiled?.policies ?? {};
      assert.ok((policies.refusal_cache_max_age_min ?? 0) > 10);

      const cells = new Map<string, CellIn>();
      const facts = new Map<number, PrFacts>();
      const add = (id: string, pr: number, scene: string) => {
        const h = head(pr);
        cells.set(id, {
          id,
          title: id,
          status: 'yellow',
          owner: 'SIM-H-01',
          evidence: `#${pr} merged`,
          doneCriterion: 'the scene passes on the landed head',
          contract: contractOf(scene),
          updatedAt: new Date(T0).toISOString(),
          updatedBy: 'SIM-H-01',
        });
        facts.set(pr, {
          pr,
          merged: true,
          landedHead: h,
          files: ['src/judge-butler/body.ts'],
          securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          reviewCoreClear: false,
          securityClear: true,
          receipt: {
            head: h,
            dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`,
            focusedFiles: 1,
            focused: { pass: 1, fail: 0 },
            grade: 'L2',
            focusedExit: 0,
            focusedList: ['src/judge-butler/body.test.ts'],
          },
        });
      };
      add('U', 48101, U_SCENE);
      add('K', 48102, K_SCENE);

      let nowMs = T0;
      const memory = fileMemory(root);
      const ports: ButlerPorts = {
        memory,
        sceneWorlds,
        merged: new Set(facts.keys()),
        clockMs: () => nowMs,
        sign() { throw new Error('no cell may sign here'); },
        readCell: id => cells.get(id) ?? null,
        freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => ({
          trusted: true,
          policyVersion: 'sim',
          requirements: input.requirements.map(q => ({
            id: q.id,
            classification: 'must' as const,
            fulfilled: true,
            evidenceIds: [input.evidence[0]?.id ?? 'x'],
            reason: 'seeded',
          })),
        }),
        simSummaries: () => [],
        prSimSummaries: () => [],
        simSourceAt: () => 'export const scene = () => true;',
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
      };
      const tick = () => withPolicies(
        policies,
        () => runTick(
          {
            now: new Date(nowMs),
            version: '0.4.19',
            build: 'b'.repeat(40),
            cells: [...cells.values()],
            prFacts: facts,
            holds: [],
            blocks: [],
            hands: [],
          },
          ports,
        ),
      );

      assert.equal(contractSceneRegistrationKey(cells.get('U')!.contract, sceneWorlds), `supervisors/${U_SCENE}`);
      assert.equal(contractSceneRegistrationKey(cells.get('K')!.contract, sceneWorlds), '');

      const t1 = await tick();
      assert.deepEqual(t1.signed, []);
      assert.deepEqual(t1.signRefused.map(x => x.cell).sort(), ['K', 'U']);
      const door1 = memory.readState().door ?? {};

      uRegistered = true;
      nowMs += 10 * 60_000;
      assert.equal(contractSceneRegistrationKey(cells.get('U')!.contract, sceneWorlds), '');

      const t2 = await tick();
      const u = t2.signRefused.find(x => x.cell === 'U');
      const k = t2.signRefused.find(x => x.cell === 'K');
      assert.ok(u && k);
      assert.equal(u.carriedMin, undefined);
      assert.equal(k.carriedMin, 10);
      assert.ok((t2.refusalCache?.changed ?? 0) >= 1);
      assert.equal(t2.refusalCache?.changedBy.contract, 1);

      const door2 = memory.readState().door ?? {};
      if (door1.U) assert.equal(door2.U?.fp === door1.U.fp && door2.U?.at === door1.U.at, false);
      if (door1.K) assert.equal(door2.K?.fp, door1.K.fp);

      ctx.recorder.event('judge.refusal-key-scene-registry', {
        tick1Refused: t1.signRefused.map(x => x.cell).sort(),
        uCarriedMin: u.carriedMin ?? null,
        kCarriedMin: k.carriedMin ?? null,
        changedByContract: t2.refusalCache?.changedBy.contract ?? 0,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`judge refusal-key scene registry: ${String(error)}`);
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
