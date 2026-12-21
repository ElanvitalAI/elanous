import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, planTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { compareValue, valueOrder, valueTier } from '../../../kit/judge-queue/value-order.js';

// Synthetic board events enter the real decision tick; only its fenced sign port writes green.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, windows, inherited-fd): n/a.
test('GOAL-JUDGE-VALUE-ORDER-PROOF: 20 signature-only cells behind 80 others sign in the first pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-value-'));
  try {
    let clock = Date.parse('2026-12-21T12:00:00Z');
    const start = clock;
    const memory = fileMemory(root);
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    const writes: string[] = [], reads: string[] = [], jobs: string[] = [];
    for (let i = 0; i < 100; i++) {
      const id = `VALUE-${i}`, pr = 43000 + i, head = pr.toString(16).padStart(40, '0');
      cells.set(id, { id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`,
        title: id + (i < 80 ? '\n- 완료 경계 증거 명령: bun test src/value.test.ts' : ''),
        doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(start + i).toISOString() });
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/value.ts', 'src/value.test.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
    }
    const ports: ButlerPorts = {
      memory, clockMs: () => clock, merged: new Set(facts.keys()),
      readCell: id => { reads.push(id); if (Number(id.split('-')[1]) < 80) clock += 60_000; return cells.get(id) ?? null; },
      freshFacts: () => facts,
      sign(id, evidence, expected, attribution, commit) { commit(() => {
        expect(cells.get(id)!.status).toBe(expected.status);
        writes.push(id); cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: attribution.decidedBy });
      }); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
        id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'focused receipt',
      })) }),
      desk: { collect: () => [], submit(kind, params) { jobs.push(`${kind}/${params.cell}`); return { key: String(jobs.length), status: 'queued', reused: false, requeued: false, attempt: 1 }; } },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const view = { now: new Date(start), version: '0.4.23', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
      workDeadlineMs: start + 60_000, signDeadlineMs: start + 60_000 };
    const report = await runTick(view, ports);
    const ready = Array.from({ length: 20 }, (_, i) => `VALUE-${80 + i}`).sort();
    expect(report.signed.slice().sort()).toEqual(ready);
    expect(writes.slice().sort()).toEqual(ready);
    expect(new Set(writes).size).toBe(20);
    expect(reads.slice(0, reads.findIndex(id => Number(id.split('-')[1]) < 80)).every(id => ready.includes(id))).toBe(true);
    expect(memory.cases().filter(c => c.kind === 'sign').map(c => c.extra?.tier)).toEqual(Array(20).fill('signature-only'));
    expect(jobs.every(job => !ready.some(id => job.endsWith('/' + id)))).toBe(true);
    // Evidence selection is also oldest-first before its submission cap.
    const evidence = [...cells.values()].slice(0, 80).reverse();
    const planned = planTick({ ...view, cells: evidence }, fileMemory(join(root, 'plan')).readState(), null, { desk: true });
    const selected = planned.actions.flatMap(a => a.kind === 'sign' && a.e4Run ? [a.cell] : []);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected).toEqual([...selected].sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1])));
    const queued = await runTick({ ...view, cells: evidence, prFacts: new Map([...facts].map(([pr, f]) => [pr, { ...f, receipt: null }])), workDeadlineMs: null, signDeadlineMs: null },
      { ...ports, memory: fileMemory(join(root, 'queue')), clockMs: () => start, readCell: id => cells.get(id) ?? null });
    expect(queued.queue?.map(row => row.cell)).toEqual(Array.from({ length: 80 }, (_, i) => `VALUE-${i}`));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('tiers are policy ordered, age ties stable, invalid policy rejected', () => {
  const order = valueOrder();
  expect(order).toEqual(['signature-only', 'evidence-needed', 'others']);
  expect(['hold', 'veto', 'security-4', 'review-wait'].map(r => valueTier(r as 'hold'))).toEqual(Array(4).fill('others'));
  expect(valueTier('missing')).toBe('evidence-needed');
  expect(valueTier('signable', true)).toBe('evidence-needed');
  expect(compareValue({ tier: 'others', since: '2026-01-01' }, { tier: 'others', since: '2026-02-01' }, order)).toBeLessThan(0);
  expect(compareValue({ tier: 'others' }, { tier: 'others' }, order)).toBe(0);
  expect(() => valueOrder(['others', 'others', 'signature-only'])).toThrow();
});
