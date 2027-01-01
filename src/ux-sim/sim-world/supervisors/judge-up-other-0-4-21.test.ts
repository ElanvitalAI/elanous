import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';

test('a missing review is refused as other and a same-head review permits signing', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'judge-other-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'JUDGE-UP-OTHER-0-4-21', seed: 1,
      engine: 'both', expectBaseFile: null, expectFile: join(packRoot, 'expect/supervisors/judge-up-other-0-4-21.json'), runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);

test('the repeated code:other scene stays green on added seeds', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  for (const seed of [2, 3]) {
    const runDir = mkdtempSync(join(tmpdir(), `judge-other-proof-s${seed}-`));
    try {
      const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'JUDGE-UP-OTHER-0-4-21', seed,
        engine: 'both', expectBaseFile: null, expectFile: join(packRoot, 'expect/supervisors/judge-up-other-0-4-21.json'), runDir });
      expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
}, 60_000);

test('the real tick carries files from another landed PR into a bound scene floor', async () => {
  const head = 'b'.repeat(40);
  const sceneFile = 'src/ux-sim/sim-world/supervisors/judge-up-other-0-4-21.ts';
  const goal = '# JUDGE-UP-OTHER-0-4-21\n필수 장면: supervisors/JUDGE-UP-OTHER-0-4-21';
  let cell: CellIn = {
    id: 'MISSION-AGENT-GROK', title: goal, status: 'yellow', owner: 'SIM', evidence: '#44986 #44987 merged',
    doneCriterion: 'The judge keeps the review evidence.',
  };
  const fact = (pr: number, files: string[], merged = true): PrFacts => ({
    pr, merged, landedHead: head, files, securityFindings: [],
    binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-scene`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
  });
  const facts = new Map<number, PrFacts>([
    [44986, fact(44986, [sceneFile])],
    [44987, fact(44987, [])],
  ]);
  const ports: ButlerPorts = {
    memory: fileMemory(mkdtempSync(join(tmpdir(), 'judge-other-landed-files-'))),
    merged: new Set([44986, 44987]), readCell: () => cell, freshFacts: () => facts,
    sign: (_id, evidence, _expected, actor) => { cell = { ...cell, status: 'green', evidence, updatedBy: actor.decidedBy }; },
    goalFloorInput: (id, prFact) => id !== cell.id ? null : {
      goal,
      diff: prFact.pr === 44986
        ? { files: [sceneFile], addedFiles: [sceneFile], diffText: `+${sceneFile}\\n` }
        : { files: [], addedFiles: [], diffText: '' },
    },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const view: ButlerView = { now: new Date('2026-12-20T00:00:00.000Z'), version: '0.4.21', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
  const result = await runTick(view, ports);
  if (!result.signed.includes(cell.id) || cell.status !== 'green')
    throw new Error(`a bound PR must use the other landed PR's scene file: ${JSON.stringify(result)}`);
});
