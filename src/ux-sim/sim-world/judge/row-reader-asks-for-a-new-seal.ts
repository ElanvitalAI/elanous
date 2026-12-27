import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'ROW-READER-ASKS-FOR-A-NEW-SEAL', SCENE = 'SETTLED-FORMULA-ONE';
const PROOF = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const T1 = '2026-12-24T09:00:00.000Z';
const T2 = '2026-12-24T09:01:00.000Z';
const text = 'The approval decision preserves the evidence';
const contract: GoalContract = {
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: text, security4: 'none', proof: PROOF }],
  edges: [],
};

const run: SimWorldScenario['run'] = async ctx => {
  const root = mkdtempSync(join(ctx.universeRoot, 'new-seal-'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]);
    if (r.status !== 0) throw Error(r.stderr);
    return r.stdout.trim();
  };
  const put = (path: string, value: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), value);
  };
  const source = `export function check(value: boolean) { if (!value) throw Error('bad'); }\ncheck(true);\n`;
  git('init', '-q');
  put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
  put(SOURCE, source);
  put(PRODUCT, 'export const approval = true;\n');
  git('add', '.');
  git('commit', '-qm', 'baseline');
  const main = git('rev-parse', 'HEAD');
  const baseline = currentHashes(repo, main, PROOF.ref, [PRODUCT]);
  const patch = `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const approval = true;\n+export const approval = false;\n`;
  const failures: string[] = [];
  const equal = (row: string, part: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) {
      failures.push(`row ${row} part ${part} expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}`);
    }
  };

  async function runCase(name: string, secondRecord: (base: Measurement) => Measurement) {
    const state = join(root, name);
    const id = `CELL-${name}`;
    const memory = fileMemory(state);
    const row: RowParts = {
      cell: id,
      row: 'C1',
      textHash: rowTextHash(text),
      scene: PROOF.ref,
      parts: [{ text: 'approval first' }],
      at: T1,
    };
    const firstRecord: Measurement = {
      cell: id,
      row: row.row,
      part: row.parts[0]!.text,
      rowHash: row.textHash,
      ...baseline,
      scene: row.scene,
      commit: main,
      patch,
      firstRedLine: 'C1 approval first expected true observed false',
      greenSeeds: [1, 2, 3, 4, 5],
      without: 'red',
      server: 'sim',
      time: T1,
    };
    writeUndoStore(state, [row], [firstRecord]);

    let cell: CellIn = { id, title: 'money approval', status: 'yellow', contract, evidence: '#101' };
    const facts = new Map<number, PrFacts>([[101, {
      pr: 101,
      merged: true,
      landedHead: main,
      files: [PRODUCT],
      securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      reviewCoreClear: true,
      securityClear: true,
      receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' },
    } as PrFacts]]);
    const summaries = [1, 2, 3, 4, 5].map(seed => ({
      runId: `101-${main.slice(0, 12)}-s${seed}-${SCENE}`,
      summary: {
        scenarios: ['legacy', 'graph'].map(engine => ({
          world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1,
        })),
      },
    }));
    const asked: Parameters<typeof quotingReader>[0][] = [];
    const sourceAt = gitSceneSourceAt(repo);
    const ports = {
      memory,
      cellReviewContext: { stateRoot: state, repo, main },
      merged: new Set(facts.keys()),
      freshFacts: () => facts,
      readCell: () => cell,
      sign: (_which: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => {
        cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' };
      }),
      expireHolds: () => [],
      post: () => null,
      answerHand: () => null,
      escalateHand: () => null,
      simSourceAt: sourceAt,
      simSummaries: () => summaries,
      doorHoldMs: 0,
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => {
        asked.push(input);
        const response = await quotingReader(input);
        if (!response.trusted) return response;
        return { ...response, requirements: response.requirements.map(r => ({ ...r, fulfilled: false, reason: 'not measured' })) };
      },
    } as unknown as ButlerPorts;

    const tick = () => withPolicies({ refusal_cache_max_age_min: 60 }, () =>
      runTick({ now: new Date(T1), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));

    await tick();
    equal('U1', `${name}: initial asked`, 1, asked.length);
    await tick();
    equal('E1', `${name}: no new record does not ask again`, 1, asked.length);

    writeUndoStore(state, [], [secondRecord(firstRecord)]);
    await tick();
    equal('C1', `${name}: new sealed record asks once more`, 2, asked.length);
    equal('C1', `${name}: second ask evidence ids`, ['SCENE', 'UNDO'], asked[1]?.evidence.map(e => e.id));
    await tick();
    equal('E1', `${name}: round after new record does not ask again`, 2, asked.length);
  }

  await runCase('NEW-TIME', r => ({ ...r, time: T2 }));
  await runCase('SAME-TIME-NEW-SEAL', r => ({ ...r, server: 'sim-2' }));

  ctx.recorder.event('simkit.metric', { tasks: 2, completed: failures.length ? 0 : 2 });
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A new sealed record of a row makes the row reader ask once more',
  run,
}];
