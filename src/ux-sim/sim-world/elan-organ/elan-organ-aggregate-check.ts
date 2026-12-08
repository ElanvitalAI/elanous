// Done when: The captain packages the declared department artifacts and verifies matching area and budget facts.
// Done when: A mismatched area goes through conflict and decision to reassign the owning department with both values.
// Done when: Corrected artifacts pass the checks and emit a conflict-resolved event.
// Done when: A missing required artifact or unavailable decision never silently passes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseAggregateSpec, runAggregate, aggregateEvents } from '../../../kit/elan-organ/aggregate-package.js';
import { readArtifactEnvelopes } from '../../../kit/elan-organ/artifact.js';
import type { SimWorldScenario } from '../types.js';

const declaration = `
package:
  id: proposal-package
  title: Proposal
  parts:
    - { role: mice, artifact: mice.requirements, required: true }
    - { role: admin, artifact: admin.budget, required: true }
checks:
  - { id: booth-area, label: Booth area, left: mice.requirements.booth_area_m2, op: eq, right: admin.budget.booth_area_m2, owner: admin }
  - { id: budget-cap, label: Budget within RFP, left: admin.budget.total_krw, op: lte, right: mice.requirements.budget_cap_krw, owner: admin }
conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.max_reassign }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-AGGREGATE-CHECK',
  title: 'Captain aggregates artifacts and cross-checks conflicts through the organ graph',
  async run(ctx) {
    const specResult = parseAggregateSpec(parse(declaration), { max_reassign: 2 });
    if (!specResult.spec) return { ok: false, diff: `declaration rejected: ${specResult.errors.join('; ')}` };
    const spec = specResult.spec;
    const dir = join(ctx.universeRoot, 'artifacts');
    mkdirSync(dir, { recursive: true });
    const write = (id: string, role: string, facts: Record<string, number>) => writeFileSync(join(dir, `${role}.artifact.json`), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: join(dir, `${role}.txt`),
      producedBy: { elan: role, template: 'worker', role }, version: 1, facts,
    }));
    write('mice.requirements', 'mice', { booth_area_m2: 36, budget_cap_krw: 100 });
    const parts = (area: number) => {
      write('admin.budget', 'admin', { booth_area_m2: area, total_krw: 80 });
      const read = readArtifactEnvelopes(dir);
      ctx.recorder.event('artifact.read', { refused: read.refused, ids: read.envelopes.map(e => e.id) });
      return { mice: read.envelopes.filter(e => e.producedBy.role === 'mice'), admin: read.envelopes.filter(e => e.producedBy.role === 'admin') };
    };
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const root = join(ctx.universeRoot, 'runner');
    ctx.recorder.step('matching package');
    const ok = await runAggregate({ spec, parts: parts(36), root, runId: 'matching' });
    ctx.recorder.event('aggregate.matching', { outcome: ok.outcome, path: ok.path, checks: ok.checks });
    if (!same([ok.outcome, ok.package.parts.map(p => p.id), ok.path, ok.checks.map(c => c.ok)], ['package-ok', ['mice.requirements', 'admin.budget'], ['aggregate', 'check-booth-area', 'check-budget-cap', 'package-ok'], [true, true]]))
      return { ok: false, diff: 'matching artifacts were not packaged and verified' };
    ctx.recorder.step('conflict decision');
    const conflict = await runAggregate({ spec, parts: parts(54), root, runId: 'conflict', decide: async input => ({ site: input.site, choice: 'reassign-admin', path: 'jev', confidence: 0.99, why: 'repair', fenced: [] }) });
    const events = aggregateEvents(conflict, { organ: 'event', gen: 1, at: '2026-12-01T00:00:00Z', seq0: 0 });
    ctx.recorder.event('aggregate.conflict', { outcome: conflict.outcome, path: conflict.path, reassign: conflict.reassign, events });
    if (!same([conflict.outcome, conflict.path, conflict.reassign?.role, events.map(e => e.type)], ['reassign', ['aggregate', 'check-booth-area', 'conflict', 'decide', 'reassign'], 'admin', ['aggregate', 'consistency-check', 'signal.sent']]) || !conflict.reassign?.note.includes('36') || !conflict.reassign.note.includes('54'))
      return { ok: false, diff: 'area conflict did not reach owner reassign with both values' };
    ctx.recorder.step('corrected package');
    const corrected = await runAggregate({ spec, parts: parts(36), root, runId: 'corrected', prior: conflict });
    const resolvedEvents = aggregateEvents(corrected, { organ: 'event', gen: 1, at: '2026-12-01T00:00:00Z', seq0: 0 });
    ctx.recorder.event('aggregate.corrected', { outcome: corrected.outcome, checks: corrected.checks, events: resolvedEvents });
    if (!same([corrected.outcome, corrected.checks.map(c => c.ok), resolvedEvents.map(e => e.type)], ['package-ok', [true, true], ['aggregate', 'consistency-check', 'consistency-check', 'conflict-resolved']]))
      return { ok: false, diff: 'corrected package did not pass and report conflict resolution' };
    ctx.recorder.step('missing and unavailable decision');
    const missingParts = parts(36); missingParts.admin = [];
    const missing = await runAggregate({ spec, parts: missingParts, root, runId: 'missing' });
    const fence = await runAggregate({ spec, parts: parts(54), root, runId: 'fence' });
    ctx.recorder.event('aggregate.fences', { missing: missing.missing, missingOutcome: missing.outcome, fenceOutcome: fence.outcome, decision: fence.conflict });
    if (!same([missing.outcome, missing.missing, missing.path, fence.outcome, fence.conflict?.path], ['missing', ['admin'], ['aggregate', 'missing'], 'ask-owner', 'rule-fallback']))
      return { ok: false, diff: 'missing artifact or unavailable decision did not stop the package' };
    return { ok: true };
  },
}, {
  id: 'AGGREGATE-POLICY-RIGHT-FILENAME',
  title: 'Aggregate checks the artifact basename and a numeric policy threshold',
  async run(ctx) {
    const raw = parse(declaration);
    raw.checks = parse(`
- { id: filename, label: Brief filename, left: admin.budget.$filename, op: eq, right: mice.requirements.expected_filename, owner: admin }
- { id: sources, label: Minimum sources, left: mice.requirements.source_count, op: gte, right: $policies.min_sources, owner: mice }
`);
    const missing = parseAggregateSpec(raw, { max_reassign: 1 });
    const parsed = parseAggregateSpec(raw, { max_reassign: 1, min_sources: 2 });
    if (!parsed.spec) return { ok: false, diff: parsed.errors.join(' | ') };
    const spec = parsed.spec;
    const dir = join(ctx.universeRoot, 'policy-artifacts');
    mkdirSync(dir, { recursive: true });
    const write = (id: string, role: string, filename: string, facts: Record<string, string | number>) => {
      writeFileSync(join(dir, `${role}.artifact.json`), JSON.stringify({
        apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: join(dir, filename),
        producedBy: { elan: role, template: 'worker', role }, version: 1, facts,
      }));
    };
    const run = (runId: string, filename: string, count: number) => {
      write('mice.requirements', 'mice', 'sources.md', { expected_filename: 'brief.md', source_count: count });
      write('admin.budget', 'admin', filename, { $filename: 'ignored.md' });
      const { envelopes } = readArtifactEnvelopes(dir);
      return runAggregate({ spec, root: ctx.universeRoot, runId,
        parts: { mice: envelopes.filter(e => e.producedBy.role === 'mice'), admin: envelopes.filter(e => e.producedBy.role === 'admin') } });
    };
    const match = await run('match', 'brief.md', 2);
    const wrongName = await run('wrong-name', 'draft.md', 2);
    const tooFew = await run('too-few', 'brief.md', 1);
    const observed = { match: match.checks, wrongName: wrongName.checks, tooFew: tooFew.checks, errors: missing.errors };
    ctx.recorder.event('aggregate.policy-filename', observed);
    return !missing.spec && missing.errors.includes('aggregate.checks[1].right: policy must be a finite nonnegative number')
      && match.outcome === 'package-ok' && match.checks.length === 2 && match.checks.every(c => c.ok)
      && wrongName.outcome === 'ask-owner' && wrongName.checks[0]?.id === 'filename' && wrongName.checks[0].ok === false
      && tooFew.outcome === 'ask-owner' && tooFew.checks[1]?.id === 'sources' && tooFew.checks[1].ok === false
      ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
