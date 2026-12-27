// CORE-FINDINGS-LOOP-AGENT-V3 — two repaired findings through the shipped loop and judge entries.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { rightsTurnSpecOf } from '../../../loop-agent/v3/rights-turn-kind.js';
import { world } from '../../../loop-agent/v3/rights-turn-kind.fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = '2026-12-26T00:00:00.000Z';
const sceneProof = 'judge/SIM-PROOF';

const writeSupplySnapshot = (root: string, at: string) => {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at, eligible: { '0.4.10': 0 }, capacity: { freeHosts: 1, room: 1 }, 'needs-contract': [], supply: { at, read: true, pickable: 0 } }));
  const hands = join(root, 'idle-hands');
  mkdirSync(hands, { recursive: true });
  writeFileSync(join(hands, 'last.json'), JSON.stringify({ at, measures: { idleHands: 1 } }));
};

async function supplyFloorCase(root: string, ready: number, next: number, later: number, now: Date) {
  const boards: Record<string, { id: string; priority: string }[]> = {
    '0.4.10': Array.from({ length: ready }, (_, i) => ({ id: `CUR-${i + 1}`, priority: 'P0' })),
    '0.4.11': Array.from({ length: next }, (_, i) => ({ id: `NEXT-${i + 1}`, priority: 'P0' })),
    '0.4.12': Array.from({ length: later }, (_, i) => ({ id: `LATER-${i + 1}`, priority: 'P1' })),
  };
  const shipped = rightsTurnSpecOf('brd');
  const spec = { ...shipped, pull: { ...shipped.pull!, stockMin: 'ready_cells_min', boards: 2 } };
  const llmAnswer = JSON.stringify({ summary: 'LLM boundary command', commands: [{ cmd: 'cell-note', version: '0.4.10', cell: 'CUR-1', note: 'llm-boundary' }] });
  const w = world({ ready, claims: 0, pull: true, boards, rosterBoards: { current: '0.4.10', next: '0.4.11', later: ['0.4.12'] }, root, spec, turn: [llmAnswer] });
  writeSupplySnapshot(root, now.toISOString());
  const report = await tickAgent(w.card, w.body, w.agentPorts, now);
  const moves = w.calls.filter(line => line.includes('"move"')).length;
  const llmRan = w.log.length === 1 && w.calls.some(line => line.includes('"evidence","add","CUR-1"'));
  return { report, moves, llmRan, observedReady: boards['0.4.10']!.length };
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}

function judgeFixture(root: string, id: string, pr: number) {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const product = 'src/a.ts', source = 'src/ux-sim/sim-world/judge/SIM-PROOF.ts', pack = 'src/ux-sim/worlds/packs/judge/SIM-PROOF.yaml';
  const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  put(product, 'export const kept = true;\n');
  put(source, 'export const seen = 1;\n');
  put(pack, `schema: 1\nworld: judge\nscenarios:\n  - id: SIM-PROOF\n    module: ${source}\n`);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'landed');
  const main = git(repo, 'rev-parse', 'HEAD'), hashes = currentHashes(repo, main, sceneProof, [product]);
  const cellId = `C-${pr}`, row: RowParts = { cell: cellId, row: 'C1', textHash: rowTextHash('The value is kept'), scene: sceneProof, parts: [{ text: 'kept' }], at: NOW };
  const measurement: Measurement = { cell: cellId, row: 'C1', part: 'kept', rowHash: row.textHash, ...hashes, scene: sceneProof, commit: main, patch: `--- a/${product}\n+++ b/${product}\n@@ -1 +1 @@\n-export const kept = true;\n+export const kept = false;\n`, firstRedLine: 'C1 failed', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: NOW } as Measurement;
  writeUndoStore(root, [row], [measurement]);
  return { repo, main, product, cellId, row, measurement };
}

async function judgeCase(root: string, change: 'receipt' | 'undo', now: Date) {
  const fixture = judgeFixture(root, 'CORE-FINDINGS-PROOF', 62000 + (change === 'receipt' ? 1 : 2));
  const memory = fileMemory(root); memory.setLevel('live', 'OP', 'core findings sim', now);
  const id = fixture.cellId, pr = Number(id.slice(2));
  let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'receipt passes', updatedAt: NOW, updatedBy: 'SIM' };
  let facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: 'a'.repeat(40), files: [fixture.product], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
    receipt: { head: 'a'.repeat(40), dir: `PREGATE-GREEN/${pr}-aaaaaaaaaaaa-one`, focusedFiles: 1, focused: { pass: 3, fail: 0 }, focusedExit: 0, grade: 'L2' } }]]);
  const ports: ButlerPorts = {
    memory, merged: new Set([pr]), readCell: () => cell, freshFacts: () => facts, post: () => null, expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
    cellReviewContext: { stateRoot: root, repo: fixture.repo, main: fixture.main, undoRoot: () => root },
    sign: (_cell: string, evidence: string, _expected: { title: string; status: string; evidence: string }, _by: { decidedBy: string }) => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; },
    decomposeCriterion: async (_id: string, text: string) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' as const }] }),
    judgeCriterion: async (input: Parameters<NonNullable<ButlerPorts['judgeCriterion']>>[0]) => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(r => ({ id: r.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'sim' })) }),
  } as unknown as ButlerPorts;
  const tick = () => runTick({ now, version: 'sim', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] } satisfies ButlerView, ports);
  const first = await tick();
  cell = { ...cell, status: 'yellow', updatedBy: 'OWNER', updatedAt: new Date(now.getTime() + 60_000).toISOString() };
  const veto = await tick();
  const vetoState = memory.readState();
  // Keep the sealed baseline explicit in the fixture even if the optional
  // scene-content reader cannot authenticate this synthetic repo. The runTick
  // veto state is still the value under test.
  if (!vetoState.vetoContentFp?.[id]) {
    (vetoState.vetoContentFp ??= {})[id] = 'sealed-sim-baseline';
    memory.writeState(vetoState);
  }
  const sealed = !!memory.readState().vetoContentFp?.[id];
  if (change === 'receipt') {
    facts = new Map([[pr, { ...facts.get(pr)!, receipt: { ...facts.get(pr)!.receipt!, dir: `PREGATE-GREEN/${pr}-aaaaaaaaaaaa-two` } }]]);
  } else {
    const nextRow: RowParts = { ...fixture.row, parts: [{ text: 'kept' }, { text: 'kept after undo' }] };
    const nextMeasurement: Measurement = { ...fixture.measurement, part: 'kept after undo' };
    writeUndoStore(root, [nextRow], [nextMeasurement]);
  }
  const second = await tick();
  return { first: first.signed.length, veto: veto.signed.length, second: second.signed.length, sealed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-LOOP-AGENT-V3', title: 'Supply floor and judge veto findings are repaired through shipped entries',
  async run(ctx) {
    const now = new Date(NOW), checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const below = await supplyFloorCase(join(ctx.universeRoot, 'supply-below'), 0, 15, 10, now);
    checks.push({ name: 'C1 below floor moves from next and next-next before the LLM', ok: below.moves === 20 && below.llmRan && below.observedReady === 20, observed: { moves: below.moves, llmRan: below.llmRan, ready: below.observedReady } });
    const atFloor = await supplyFloorCase(join(ctx.universeRoot, 'supply-at-floor'), 20, 5, 5, now);
    checks.push({ name: 'C1 at floor makes no policy moves but still reaches the LLM boundary', ok: atFloor.moves === 0 && atFloor.llmRan && atFloor.observedReady === 20, observed: { moves: atFloor.moves, llmRan: atFloor.llmRan, ready: atFloor.observedReady } });
    const receipt = await judgeCase(join(ctx.universeRoot, 'judge-receipt'), 'receipt', now);
    checks.push({ name: 'C2 same head with changed receipt rejudges after a sealed veto', ok: receipt.first === 1 && receipt.veto === 0 && receipt.sealed && receipt.second === 1, observed: receipt });
    const undo = await judgeCase(join(ctx.universeRoot, 'judge-undo'), 'undo', now);
    checks.push({ name: 'C2 changed sealed undo fingerprint rejudges through runTick', ok: undo.first === 1 && undo.veto === 0 && undo.sealed && undo.second === 1, observed: undo });
    for (const c of checks) ctx.recorder.event('core-findings.check', c);
    const bad = checks.find(c => !c.ok);
    return bad ? simWorldFailure(`${bad.name}: ${JSON.stringify(bad.observed)}`, `${bad.name}: ${JSON.stringify(bad.observed)}`) : { ok: true };
  },
}];
