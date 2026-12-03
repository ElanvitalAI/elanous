// S: members produce independent facts. C: mismatches must not silently pass.
// Q: does the actual runner merge, verify, decide, and expose the resolution?
// A: literal organ declarations and artifact facts exercise all graph exits.
import { describe, test, expect } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseAggregateSpec, runAggregate, aggregateEvents } from './aggregate-package.js';
import type { ArtifactEnvelope } from './artifact.js';
const declaration = `
package:
  id: proposal-package
  title: Proposal
  parts:
    - { role: mice, artifact: mice.requirements, required: true }
    - { role: design, artifact: design.plan, required: true }
    - { role: admin, artifact: admin.budget, required: true }
    - { role: promo, artifact: promo.plan, required: true }
checks:
  - { id: booth-area, label: Booth area, left: mice.requirements.booth_area_m2, op: eq, right: admin.budget.booth_area_m2, owner: admin }
  - { id: budget-cap, label: Budget within RFP, left: admin.budget.total_krw, op: lte, right: mice.requirements.budget_cap_krw, owner: admin }
conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.max_reassign }
`;
// 출처: 내부 문서 `ELAN-ORGANS` §17 — the literal policies block of the declaration under test
const POLICIES = { max_reassign: 2 };
const spec = parseAggregateSpec(parse(declaration), POLICIES).spec!;
const envelope = (id: string, role: string, facts: Record<string, number>): ArtifactEnvelope => ({ apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: `/tmp/${id}`, producedBy: { elan: role, template: 'worker', role }, version: 1, facts });
const parts = (area: number) => ({ mice: [envelope('mice.requirements', 'mice', { booth_area_m2: 36, budget_cap_krw: 100 })], design: [envelope('design.plan', 'design', {})], admin: [envelope('admin.budget', 'admin', { booth_area_m2: area, total_krw: 80 })], promo: [envelope('promo.plan', 'promo', {})] });
const root = () => mkdtempSync(join(tmpdir(), 'aggregate-sim-'));
describe('aggregate graph', () => {
  test('AGG-OK', async () => {
    const r = await runAggregate({ spec, parts: parts(36), root: root(), runId: 'ok' });
    expect(r.outcome).toBe('package-ok'); expect(r.package.parts.map(p => p.id)).toEqual(['mice.requirements', 'design.plan', 'admin.budget', 'promo.plan']);
    expect(r.moves.map(m => m.kind)).toEqual(['aggregate', 'consistency-check', 'consistency-check']);
    expect(r.path).toEqual(['aggregate', 'check-booth-area', 'check-budget-cap', 'package-ok']);
  });
  test('AGG-CONFLICT and resolution', async () => {
    const dir = root(); const r = await runAggregate({ spec, parts: parts(54), root: dir, runId: 'first', decide: async input => ({ site: input.site, choice: 'reassign-admin', path: 'jev', confidence: 0.99, why: 'repair', fenced: [] }) });
    expect(r.outcome).toBe('reassign'); expect(r.reassign?.role).toBe('admin'); expect(r.reassign?.note).toContain('36'); expect(r.reassign?.note).toContain('54');
    expect(r.path).toEqual(['aggregate', 'check-booth-area', 'conflict', 'decide', 'reassign']);
    expect(aggregateEvents(r, { organ: 'event', gen: 1, at: '2026-12-01T00:00:00Z', seq0: 0 }).map(e => e.type)).toEqual(['aggregate', 'consistency-check', 'signal.sent']);
    const next = await runAggregate({ spec, parts: parts(36), root: dir, runId: 'second', prior: r });
    expect(next.outcome).toBe('package-ok'); expect(next.moves.find(m => m.kind === 'conflict-resolved')?.units).toEqual(['booth-area']);
    expect(aggregateEvents(next, { organ: 'event', gen: 1, at: '2026-12-01T00:00:00Z', seq0: 0 }).map(e => e.type)).toEqual(['aggregate', 'consistency-check', 'consistency-check', 'conflict-resolved']);
  });
  test('AGG-FENCE', async () => { const r = await runAggregate({ spec, parts: parts(54), root: root(), runId: 'fence' }); expect(r.outcome).toBe('ask-owner'); expect(r.conflict?.path).toBe('rule-fallback'); });
  test('AGG-MISSING', async () => { const p = parts(36); p.admin = []; const r = await runAggregate({ spec, parts: p, root: root(), runId: 'missing' }); expect(r.outcome).toBe('missing'); expect(r.missing).toEqual(['admin']); expect(r.path).toEqual(['aggregate', 'missing']); });
  test('AGG-SPEC', () => { const raw = parse(declaration); raw.conflict.max_reassign = POLICIES.max_reassign; raw.checks[0].op = 'bogus'; raw.checks[0].left = 'mice.requirements'; const r = parseAggregateSpec(raw, POLICIES); expect(r.spec).toBeNull(); expect(r.errors.join(' ')).toContain('max_reassign'); expect(r.errors.join(' ')).toContain('.op'); expect(r.errors.join(' ')).toContain('.left'); });
});
