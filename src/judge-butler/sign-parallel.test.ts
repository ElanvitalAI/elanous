import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { fileMemory } from './memory.js';

async function exercise(mode: 'normal' | 'outage' | 'stale' | 'single-outage') {
  const root = mkdtempSync(join(tmpdir(), 'judge-parallel-'));
  try {
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    const count = 8;
    for (let i = 1; i <= count; i++) {
      const id = `PAR-${i}`, pr = 43000 + i, head = i.toString(16).padStart(40, '0');
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
      facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
    }
    let active = 0, max = 0, started = 0;
    const activeAtStart: number[] = [], writes: string[] = [], supervisors: string[] = [];
    const memory = fileMemory(root);
    const ports: ButlerPorts = {
      memory, merged: new Set(facts.keys()),
      readCell: id => cells.get(id) ?? null,
      freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
      sign(id, evidence, expected, attribution) {
        const c = cells.get(id)!;
        expect(c.status).toBe(expected.status);
        writes.push(id); supervisors.push(attribution.supervisedBy); cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
      },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => {
        const index = started++; activeAtStart.push(++active); max = Math.max(max, active);
        await new Promise(resolve => setTimeout(resolve, index === 0 ? 30 : 5));
        if (mode === 'stale' && index === 1) {
          const fact = facts.get(43001)!;
          facts.set(43001, { ...fact, receipt: { ...fact.receipt!, head: 'f'.repeat(40) } });
        }
        active--;
        if (mode === 'outage' || (mode === 'single-outage' && index === 0)) throw new Error('judge unavailable');
        return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'fixture' })) };
      },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const view: ButlerView = { now: new Date(), version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
    const result = await runTick(view, ports);
    return { supervisors, ids: [...cells.keys()], result, writes, max, activeAtStart, state: memory.readState(), cases: memory.cases() };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('delayed assessments overlap while signs, state and cases remain ordered and unique', async () => {
  const w = await exercise('normal');
  expect(w.max).toBe(4);
  expect(w.writes).toEqual(w.ids);
  expect(w.result.signed).toEqual(w.ids);
  expect(Object.keys(w.state.signed)).toEqual(w.ids);
  expect(w.cases.filter(c => c.kind === 'sign').map(c => c.subject)).toEqual(w.ids);
}, 20_000);

test('unavailable judgments above the policy threshold degrade to serial', async () => {
  const w = await exercise('outage');
  expect(w.max).toBe(4);
  expect(w.activeAtStart).toEqual([1, 2, 3, 4, 1, 1, 1, 1]);
  expect(w.supervisors).toEqual(['JUD', 'JUD', 'JUD', 'JUD', 'JUD', 'JUD', 'JUD', 'JUD']);
  expect(w.cases.filter(c => c.kind === 'sign-degraded').map(c => c.subject)).toEqual(['PAR-4']);
  expect(w.writes).toEqual(w.ids);
});

test('one unavailable judgment does not serialize unrelated judgments', async () => {
  const w = await exercise('single-outage');
  expect(w.activeAtStart).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
  expect(w.cases.filter(c => c.kind === 'sign-degraded')).toEqual([]);
  expect(w.result.signed).toEqual(w.ids);
  expect(w.cases.filter(c => c.kind === 'sign').find(c => c.subject === 'PAR-1')?.why).toContain('judge');
});

test('a receipt that changes during overlapping assessments cannot be signed', async () => {
  const w = await exercise('stale');
  expect(w.max).toBe(4);
  expect(w.result.signRefused.map(row => row.cell)).toEqual(['PAR-1']);
  expect(w.writes).toEqual(['PAR-2', 'PAR-3', 'PAR-4', 'PAR-5', 'PAR-6', 'PAR-7', 'PAR-8']);
});
