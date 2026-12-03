// ELAN-ORGAN-ESCALATION-RULE ⊕ ELAN-ORGAN-AGGREGATE — the rule (single by default · fired ∧ justified → a closed choice) and the
// captain's aggregate@1 step (merge ⊕ consistency checks ⊕ serialize on conflict). Literals only (rule 11).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregateParts, compileCaptainGraph, runOrganAggregate, type OrganPart } from './aggregate.js';
import { decideEscalation, loadEscalationPolicy, parseEscalationPolicy } from './escalate.js';
import { loadOrgans } from './spec.js';

const P = loadEscalationPolicy().policy!;
const U = (id: string, files: string[]) => ({ id, files });
const THREE = [U('a', ['x.ts']), U('b', ['y.ts']), U('c', ['z.ts'])];

test('the shipped escalation policy loads · default stay-single · an organ default is refused', () => {
  expect(loadEscalationPolicy().errors).toEqual([]);
  expect(P.justified).toEqual({ parallel: true, skills: false, stall: false });
  expect(parseEscalationPolicy('version: 1\ndefault: form-organ\n').errors).toContain('default: stay-single (an organ is never the default)');
});

test('no trigger → stay single without asking', async () => {
  const d = await decideEscalation({ units: [U('a', ['x.ts']), U('b', ['x.ts'])], failedBodies: 0, wallUsedRatio: 0, left: 2 }, P, async () => { throw new Error('must not ask'); });
  expect([d.choice, d.path, d.fired]).toEqual(['stay-single', 'no-trigger', []]);
});

test('parallel fired ∧ justified → the closed choice is asked · Jev away = the rule (form-organ) · parts by hot-file lanes', async () => {
  const asked: string[] = [];
  const d = await decideEscalation({ units: THREE, failedBodies: 0, wallUsedRatio: 0, left: 3 }, P, async (i) => {
    asked.push(`${i.site}:${Object.keys(i.choices).join('|')}`);
    return { site: i.site, choice: i.rule().choice, path: 'rule-fallback', confidence: null, why: 'jev away', fenced: [] };
  });
  expect(asked).toEqual(['elan.organ.escalate:stay-single|form-organ']);
  expect([d.choice, d.fired, d.justified, d.parts]).toEqual(['form-organ', ['parallel'], ['parallel'], [['a'], ['b'], ['c']]]);
});

test('RAM slots cap the parallel trigger (A/B: the low-memory world lost to waits) · a stall that fired is not justified', async () => {
  const slots1 = await decideEscalation({ units: THREE, failedBodies: 0, wallUsedRatio: 0, left: 3, slots: 1 }, P);
  expect([slots1.choice, slots1.path]).toEqual(['stay-single', 'no-trigger']);
  const stall = await decideEscalation({ units: [U('a', ['x.ts'])], failedBodies: 2, wallUsedRatio: 0.2, left: 1 }, P);
  expect([stall.choice, stall.path, stall.fired]).toEqual(['stay-single', 'unjustified', ['stall']]);
});

const part = (p: string, units: string[], files: string[], outcome = 'done', base = 'b1'): OrganPart => ({ part: p, units, outcome, files, base, evidence: [`${p} ok`] });

test('aggregate: merged and consistent → done · a shared file → conflict · an unfinished part → needs-human', () => {
  const spec = loadOrgans().find(o => o.spec?.id === 'dev-mission')!.spec!.aggregate!;
  const ok = aggregateParts([part('p1', ['a'], ['x.ts']), part('p2', ['b'], ['y.ts'])], ['a', 'b'], spec);
  expect([ok.outcome, ok.merged.units, ok.merged.files]).toEqual(['done', ['a', 'b'], ['x.ts', 'y.ts']]);
  const clash = aggregateParts([part('p1', ['a'], ['x.ts', 'bun.lock']), part('p2', ['b'], ['y.ts', 'bun.lock'])], ['a', 'b'], spec);
  expect([clash.outcome, clash.checks.find(c => c.check === 'no-file-overlap')!.detail]).toEqual(['conflict', 'bun.lock ← p1+p2']);
  const half = aggregateParts([part('p1', ['a'], ['x.ts']), part('p2', ['b'], ['y.ts'], 'failed')], ['a', 'b'], spec);
  expect(half.outcome).toBe('needs-human');
  const bases = aggregateParts([part('p1', ['a'], ['x.ts'], 'done', 'b1'), part('p2', ['b'], ['y.ts'], 'done', 'b2')], ['a', 'b'], spec);
  expect([bases.outcome, bases.checks.find(c => c.check === 'same-base')!.parts]).toEqual(['conflict', ['p2']]);
});

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'organ-aggregate-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

test('the captain graph runs aggregate@1 through runGraph: conflict → serialize re-run → aggregate again → done', async () => {
  const spec = loadOrgans().find(o => o.spec?.id === 'dev-mission')!.spec!;
  const cap = compileCaptainGraph(spec);
  expect('yaml' in cap && cap.yaml.includes('call: aggregate@1')).toBe(true);
  const reran: string[] = [];
  const r = await runOrganAggregate({ spec, root, runId: 'cap-1', units: ['a', 'b'], parts: [part('part-1', ['a'], ['x.ts', 'bun.lock']), part('part-2', ['b'], ['y.ts', 'bun.lock'])],
    rerun: async (p) => { reran.push(p.part); return part(p.part, [...p.units], ['y.ts']); } });
  expect([r.outcome, r.rounds, r.reruns, reran]).toEqual(['done', 2, ['part-2'], ['part-2']]);
  expect(r.path).toEqual(['aggregate', 'resolve', 'aggregate', 'done']);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('the captain graph stops at needs-human after max_rounds conflicts', async () => {
  const spec = loadOrgans().find(o => o.spec?.id === 'dev-mission')!.spec!;
  const r = await runOrganAggregate({ spec, root, runId: 'cap-2', units: ['a', 'b'], parts: [part('part-1', ['a'], ['x.ts']), part('part-2', ['b'], ['x.ts'])],
    rerun: async (p) => p });
  expect([r.outcome, r.rounds, r.path]).toEqual(['needs-human', 3, ['aggregate', 'resolve', 'aggregate', 'resolve', 'aggregate']]);
}, 60_000); // not-policy: test timeout of a real runGraph run
