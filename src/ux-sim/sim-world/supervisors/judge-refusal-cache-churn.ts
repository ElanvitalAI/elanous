import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const REGISTERED_SCENE = 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF';
const headOf = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);

const contractOf = (scene: string): GoalContract => ({
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{
    id: 'C1',
    claim: 'scene passes on landed head',
    security4: 'none',
    proof: { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' },
  }],
  edges: [],
});

const scenario = (cacheOff: boolean): SimWorldScenario => ({
  id: cacheOff ? 'MAIN-RED-WAVE-658' : 'JUDGE-REFUSAL-CACHE-CHURN',
  title: cacheOff ? 'Cache OFF: restart retries failed selfRun once on a new build before door expiry'
    : 'Unchanged refused cells carry across build updates; changed evidence/contract/review re-judges',
  async run(ctx) {
    const shipped = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), {
      triggersDir: join(REPO, 'graphs', 'triggers'),
    }).compiled?.policies ?? {};
    const policies = cacheOff ? { ...shipped, refusal_cache_max_age_min: 0, door_hold_min: 360 } : shipped;
    const memory = fileMemory(ctx.universeRoot);
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    const T0 = Date.parse('2026-12-22T18:03:00.000Z');
    let nowMs = T0;

    const addCell = (id: string, pr: number, hasReceipt: boolean) => {
      const h = headOf(pr);
      cells.set(id, {
        id,
        title: id,
        status: 'yellow',
        owner: 'SIM-H-01',
        evidence: `#${pr} merged`,
        doneCriterion: 'the scene passes on the landed head',
        contract: contractOf(REGISTERED_SCENE),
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
        reviewCoreClear: hasReceipt ? false : true,
        securityClear: true,
        scenes: hasReceipt ? [REGISTERED_SCENE] : [],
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

    // C-REVIEW: has sim receipt, refused on missing r1 core review (never runs selfRun).
    // C-SELFRUN: missing sim receipt, runs selfRun and fails rc=1 on build-a.
    addCell('C-REVIEW', 49101, true);
    addCell('C-SELFRUN', 49102, false);

    let simRuns: string[] = [];
    let judgedCells: string[] = [];
    const ports: ButlerPorts = {
      memory,
      merged: new Set(facts.keys()),
      clockMs: () => nowMs,
      sign(id, evidence, _expected, actor, commit) {
        commit(() => cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: actor.decidedBy }));
      },
      readCell: id => cells.get(id) ?? null,
      freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => {
        judgedCells.push(input.cellId);
        return {
          trusted: true,
          policyVersion: 'sim',
          requirements: input.requirements.map(q => ({
            id: q.id,
            classification: 'must' as const,
            fulfilled: true,
            evidenceIds: [input.evidence[0]?.id ?? 'x'],
            reason: input.sceneReview ? 'if (starved.length) fails.push(`C2: new-receipt cells not signed: ${JSON.stringify(starved)}`);' + "return fails.length ? { ok: false, diff: fails.join('\\n') } : { ok: true };" : 'seeded',
          })),
        };
      },
      runSimScene: (_world, scene, pr, head) => {
        simRuns.push(`${scene}@${pr}`);
        return { rc: 1, out: `failed ${scene} ${head.slice(0, 12)}` };
      },
      simSummaries: () => [1, 2, 3, 4, 5].map(seed => ({
        runId: `49101-${headOf(49101).slice(0, 12)}-s${seed}-${REGISTERED_SCENE}`,
        summary: {
          ok: true,
          seed,
          engine: 'both',
          scenarios: [
            { world: 'supervisors', scenario: REGISTERED_SCENE, seed, engine: 'legacy', verdict: 'pass', expected: null, actual: 'pass', diffFirstLine: null, observedReason: null, dir: '', wallMs: 0 },
            { world: 'supervisors', scenario: REGISTERED_SCENE, seed, engine: 'graph', verdict: 'pass', expected: null, actual: 'pass', diffFirstLine: null, observedReason: null, dir: '', wallMs: 0 },
          ],
        },
      })),
      prSimSummaries: () => [],
      simSourceAt: (_head, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [],
      post: () => null,
      answerHand: () => null,
      escalateHand: () => null,
    };

    const tick = (build: string) => {
      simRuns = [];
      judgedCells = [];
      return withPolicies(policies, () => runTick({
        now: new Date(nowMs),
        version: '0.4.25',
        build,
        cells: [...cells.values()],
        prFacts: facts,
        holds: [],
        blocks: [],
        hands: [],
      }, { ...ports, memory: fileMemory(ctx.universeRoot) }));
    };

    // Tick 1 (build-a): both cells are fresh and refused. C-SELFRUN runs selfRun once.
    const t1 = await tick('build-aaaa0001');
    if (t1.signRefused.length !== 2 || simRuns.length !== 1) {
      return { ok: false, reason: 'Tick 1 did not refuse both cells and run selfRun once', diff: JSON.stringify({ refused: t1.signRefused, simRuns }) };
    }

    if (cacheOff) {
      // A new memory adapter reads the persisted failure and door, as after a restart.
      const saved = fileMemory(ctx.universeRoot);
      if (t1.refusalCache || t1.e4.fail !== 1 || !saved.readState().door?.['C-SELFRUN'] ||
          !saved.cases().some(c => c.kind === 'sim-run' && c.subject === 'C-SELFRUN' && c.why.includes('rc 1'))) {
        return { ok: false, reason: 'Failed selfRun or persisted door missing from result', diff: JSON.stringify(t1) };
      }
    }

    // Tick 2 (build-b, +5 min): restart from disk with only the build changed. C-REVIEW must carry; C-SELFRUN retries selfRun on the new build.
    nowMs += 5 * 60_000;
    const t2 = await tick('build-bbbb0002');
    const cReview2 = t2.signRefused.find(r => r.cell === 'C-REVIEW');
    const reviewHeld = cacheOff
      ? !t2.refusalCache && cReview2?.why === t1.signRefused.find(r => r.cell === 'C-REVIEW')?.why
      : t2.refusalCache?.carried === 1 && cReview2?.carriedMin === 5;
    if (!reviewHeld || judgedCells.includes('C-REVIEW') || simRuns.length !== 1 || (cacheOff && t2.e4.fail !== 1)) {
      return {
        ok: false,
        reason: 'Build change churned unchanged refusal C-REVIEW or failed to retry C-SELFRUN',
        diff: JSON.stringify({ cache: t2.refusalCache, cReview2, judgedCells, simRuns, failed: t2.e4.fail, doorHeld: t2.doorHeld }),
      };
    }

    // Tick 3 (build-b, +5 min): neither build nor inputs changed. Both carry.
    nowMs += 5 * 60_000;
    const t3 = await tick('build-bbbb0002');
    const bothHeld = cacheOff
      ? !t3.refusalCache && t3.doorHeld?.some(c => c.cell === 'C-SELFRUN')
      : t3.refusalCache?.carried === 2;
    if (!bothHeld || judgedCells.length !== 0 || (simRuns as string[]).length !== 0) {
      return {
        ok: false,
        reason: 'Unchanged cells did not stay carried on same build',
        diff: JSON.stringify({ cache: t3.refusalCache, judgedCells, simRuns }),
      };
    }

    if (cacheOff && fileMemory(ctx.universeRoot).cases().filter(c => c.kind === 'sim-run' && c.subject === 'C-SELFRUN').length !== 2) {
      return { ok: false, reason: 'Restart lost or duplicated a selfRun record', diff: '' };
    }

    // Tick 4 (build-b, +5 min): review clears for C-REVIEW → re-judged and signed; C-SELFRUN contract changes → re-judged.
    nowMs += 5 * 60_000;
    facts.set(49101, { ...facts.get(49101)!, reviewCoreClear: true });
    cells.set('C-SELFRUN', { ...cells.get('C-SELFRUN')!, doneCriterion: 'the scene passes on the updated criterion' });
    const t4 = await tick('build-bbbb0002');
    if (!t4.signed.includes('C-REVIEW') || (!cacheOff && t4.refusalCache?.changed !== 2)) {
      return {
        ok: false,
        reason: 'Changed review or contract did not re-judge',
        diff: JSON.stringify({ signed: t4.signed, cache: t4.refusalCache }),
      };
    }

    if (!cacheOff) {
      // Change only evidence on the still-refused cell; its cached refusal must be invalidated.
      nowMs += 5 * 60_000;
      cells.set('C-SELFRUN', { ...cells.get('C-SELFRUN')!, evidence: '#49102 merged; new evidence' });
      const t5 = await tick('build-bbbb0002');
      if (t5.refusalCache?.changed !== 1) {
        return { ok: false, reason: 'Changed evidence did not invalidate the refusal', diff: JSON.stringify(t5.refusalCache) };
      }
    }

    return { ok: true };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario(false), scenario(true)];
