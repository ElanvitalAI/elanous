import { test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import { fileMemory } from './memory.js';
import type { CellIn, PrFacts } from './done-when.js';

test('unlanded fleet PR missing its goal floor is refused and relaunched by the real tick', async () => {
  const head = 'a'.repeat(40);
  const goal = '# WIN-ONBOARD-DOCTOR-NATIVE-WSL\n신설: src/cli/doctor-onboarding.ts\n필수 옵션: --onboarding';
  const cell: CellIn = { id: 'FLEET-PR-GOAL-FLOOR', title: goal, status: 'yellow', owner: 'OP', evidence: '#44986', doneCriterion: 'doctor --onboarding works', updatedAt: '2026-11-30T00:00:00.000Z', updatedBy: 'HAND-14' };
  const facts = new Map<number, PrFacts>([[44986, { pr: 44986, merged: false, landedHead: head, files: ['src/cli/doctor-readiness.ts'], securityFindings: [], binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/44986-${head.slice(0, 12)}-host-a`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } }]]);
  let signs = 0;
  const ports: ButlerPorts = { memory: fileMemory(mkdtempSync(join(tmpdir(), 'goal-floor-repro-'))), merged: new Set(), sign: () => { signs++; }, readCell: () => cell, freshFacts: () => facts, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: true, evidenceIds: ['PR-44986'], reason: 'ok' })) }),
  };
  ports.goalFloorInput = (id, fact) => id === cell.id && fact.pr === 44986 ? { goal, diff: { files: ['src/cli/doctor-readiness.ts'], addedFiles: [], diffText: '+copy tweak\n' } } : null;
  const view: ButlerView = { now: new Date('2026-11-30T01:40:00.000Z'), version: '0.4.1', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
  const tick = await runTick(view, ports);
  const actual = tick.signRefused.find(r => r.cell === cell.id)?.why ?? tick.notSigned.find(r => r.cell === cell.id)?.why ?? 'no decision';
  if (!actual.includes('goal-floor-miss')) throw new Error(`Expected goal-floor-miss for unlanded PR #44986; observed ${actual} (signs=${signs}).`);
});

test('merged fleet PR missing goal floor is not signed by the real tick', async () => {
  const head = 'a'.repeat(40);
  const goal = '# WIN-ONBOARD-DOCTOR-NATIVE-WSL\n신설: src/cli/doctor-onboarding.ts\n필수 옵션: --onboarding';
  let cell: CellIn = { id: 'FLEET-PR-GOAL-FLOOR', title: goal, status: 'yellow', owner: 'OP', evidence: '#44986 merged', doneCriterion: 'doctor --onboarding works', updatedAt: '2026-11-30T00:00:00.000Z', updatedBy: 'HAND-14' };
  const facts = new Map<number, PrFacts>([[44986, { pr: 44986, merged: true, landedHead: head, files: ['src/cli/doctor-readiness.ts'], securityFindings: [], binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/44986-${head.slice(0, 12)}-host-a`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } }]]);
  const ports: ButlerPorts = { memory: fileMemory(mkdtempSync(join(tmpdir(), 'goal-floor-merged-'))), merged: new Set([44986]), sign: (_id, evidence, _expected, attribution) => { cell = { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy }; }, readCell: () => cell, freshFacts: () => facts, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: true, evidenceIds: ['PR-44986'], reason: 'ok' })) }),
  };
  ports.goalFloorInput = (id, fact) => id === cell.id && fact.pr === 44986 ? { goal, diff: { files: ['src/cli/doctor-readiness.ts'], addedFiles: [], diffText: '+copy tweak\n' } } : null;
  const view: ButlerView = { now: new Date('2026-11-30T01:40:00.000Z'), version: '0.4.1', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
  const tick = await runTick(view, ports);
  const actual = tick.signRefused.find(r => r.cell === cell.id)?.why ?? (tick.signed.includes(cell.id) ? 'signed green' : tick.notSigned.find(r => r.cell === cell.id)?.why ?? 'no decision');
  if (!actual.includes('goal-floor-miss')) throw new Error(`Expected goal-floor-miss for merged PR #44986; observed ${actual}.`);
});
