import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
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

const ID = 'ROW-READER-SEES-THE-STAMPS', SCENE = 'SETTLED-FORMULA-ONE';
const PROOF = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const now = '2026-12-24T09:00:00.000Z';
const text = 'The approval decision preserves the evidence';
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: text, security4: 'none', proof: PROOF }], edges: [] };

const run: SimWorldScenario['run'] = async ctx => {
  const root = mkdtempSync(join(ctx.universeRoot, 'reader-')), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, value: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), value); };
  const source = `export function check(value: boolean) { if (!value) throw Error('bad'); }\n${'// long scene\n'.repeat(2000)}check(true);\n`;
  git('init', '-q');
  put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
  put(SOURCE, source); put(PRODUCT, 'export const approval = true;\n');
  git('add', '.'); git('commit', '-qm', 'baseline'); const main = git('rev-parse', 'HEAD');
  const baseline = currentHashes(repo, main, PROOF.ref, [PRODUCT]);
  const patch = `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const approval = true;\n+export const approval = false;\n`;
  const failures: string[] = [];
  const equal = (row: string, part: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`row ${row} part ${part} expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}`); };
  async function example(name: string, mode: string) {
    const state = join(root, name), id = `CELL-${name}`, memory = fileMemory(state);
    const row: RowParts = { cell: id, row: 'C1', textHash: rowTextHash(text), scene: PROOF.ref, parts: [{ text: 'approval first' }, { text: 'approval second' }], at: now };
    const records: Measurement[] = row.parts.map(part => ({ cell: id, row: row.row, part: part.text, rowHash: row.textHash, ...baseline, scene: row.scene, commit: main, patch,
      firstRedLine: `C1 ${part.text} expected true observed false`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: now }));
    if (mode === 'missing') records.pop();
    if (mode === 'stale') records[1] = { ...records[1]!, productFiles: { [PRODUCT]: 'stale' } };
    writeUndoStore(state, [row], mode === 'new' ? [] : records);
    if (mode === 'seal') { const file = join(state, 'undo-records', 'records.jsonl'); const lines = readFileSync(file, 'utf8').trimEnd().split('\n'); const broken = JSON.parse(lines[1]!); broken.firstRedLine = 'C1 approval second expected forged observed false'; lines[1] = JSON.stringify(broken); writeFileSync(file, lines.join('\n') + '\n'); }
    let cell: CellIn = { id, title: mode === 'ordinary' ? 'approval' : 'money approval', status: 'yellow', contract, evidence: '#101' };
    const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: main, files: [PRODUCT], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } } as PrFacts]]);
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${main.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    const asked: Parameters<typeof quotingReader>[0][] = [], sourceAt = gitSceneSourceAt(repo);
    const ports = { memory, cellReviewContext: { stateRoot: state, repo, main }, merged: new Set(facts.keys()), freshFacts: () => facts, readCell: () => cell,
      sign: (_which: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSourceAt: sourceAt, simSummaries: () => summaries, doorHoldMs: 0,
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => { asked.push(input); const response = await quotingReader(input); if (!response.trusted) return response; return { ...response, requirements: response.requirements.map(r => ({ ...r, fulfilled: mode === 'noquote', reason: mode === 'noquote' ? 'not a check line' : 'not measured' })) }; },
    } as unknown as ButlerPorts;
    const tick = () => withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date(now), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
    await tick();
    if (mode === 'new') {
      writeUndoStore(state, [], records); await tick();
      writeUndoStore(state, [], [{ ...records[0]!, firstRedLine: 'C1 approval first expected changed observed false', time: '2026-12-24T09:01:00.000Z' }]);
      await tick();
    }
    await tick();
    return { asked, cell, memory, id, records };
  }
  const good = await example('GOOD', 'money');
  const evidence = good.asked[0]?.evidence;
  equal('C1', 'scene', source, evidence?.[0]?.text);
  equal('C1', 'evidence ids', ['SCENE', 'UNDO'], evidence?.map(e => e.id));
  const shown = evidence?.[1] ? JSON.parse(evidence[1].text) : [];
  for (let i = 0; i < 2; i++) equal('C1', `sealed ${i + 1}`, { part: good.records[i]!.part, lines: ['-export const approval = true;', '+export const approval = false;'], firstRedLine: good.records[i]!.firstRedLine, commit: main, greenSeeds: 5 }, shown[i]);
  equal('U1', 'same records asked once', 1, good.asked.length);
  equal('U1', 'long scene', true, (evidence?.[0]?.text.length ?? 0) > 20000);
  const newer = await example('NEW', 'new');
  equal('U1', 'new records asked again once', [['SCENE'], ['SCENE', 'UNDO'], ['SCENE', 'UNDO']], newer.asked.map(input => input.evidence.map(item => item.id)));
  for (const mode of ['missing', 'stale', 'seal']) {
    const result = await example(mode.toUpperCase(), mode);
    equal('E1', `${mode} evidence`, ['SCENE'], result.asked[0]?.evidence.map(e => e.id));
    const expected = 'scene-row:' + createHash('sha256').update(JSON.stringify([result.id, { id: 'C1', text, proof: PROOF }, PROOF.ref, source])).digest('hex');
    equal('E1', `${mode} old cache key`, true, !!result.memory.readState().sent[expected]);
  }
  const noquote = await example('NOQUOTE', 'noquote');
  equal('E1', 'missing quote refused', 'yellow', noquote.cell.status);
  const ordinary = await example('ORDINARY', 'ordinary');
  equal('E1', 'record road', 'green', ordinary.cell.status);
  equal('E1', 'record road reader calls', 0, ordinary.asked.length);
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The row reader sees sealed records', run }];
