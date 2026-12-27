import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { parseCheck } from '../../../../src/copilot/goal';
import { aggregateParts } from '../../../../src/kit/elan-organ/aggregate';
import { decomposePrompt, loadCaptainPolicy, parseDecomposition } from '../../../../src/kit/elan-organ/captain-decompose';
import { organEvents } from '../../../../src/kit/elan-organ/events';
import { loadOrgans } from '../../../../src/kit/elan-organ/spec';
import { emptyBoard, organTick } from '../../../../src/kit/elan-organ/tick';
import { organViewLines, organViewRow } from '../../../../src/kit/elan-organ/view';

const repo = resolve(import.meta.dir, '../../../..');
const loaded = () => loadOrgans(repo, undefined, []).find(o => o.name === 'booth-studio')!;

test('booth-studio is loaded and listed as a valid live organ', () => {
  const organ = loaded();
  expect(organ).toBeDefined();
  expect(organ.errors).toEqual([]);
  expect(organ.spec?.level).toBe('live');
  expect(organ.members.every(m => m.resolved)).toBe(true);
  expect(organ.verbs.every(v => v.resolved)).toBe(true);
  expect(organViewLines(organViewRow(organ, null, [])).join('\n')).toContain('booth-studio  live');
});

test('captain accepts each role and policy maps every declared task brain for codex-only', () => {
  const spec = loaded().spec!;
  const policy = loadCaptainPolicy();
  const tasks = spec.members.filter(m => m.kind === 'task');
  expect(tasks.map(m => [m.role, m.template, m.isolation, m.brain, m.label])).toEqual([
    ['code', 'dev-mission', 'worktree', 'claude-acp', 'Build'],
    ['document', 'mice-analyst', 'none', 'brain-high', 'Spec'],
    ['verify', 'mission', 'none', 'brain-high', 'Check'],
  ]);
  expect(tasks.map(m => policy.profiles['codex-only']!.members[m.brain!])).toEqual(['terra-default', 'terra-default', 'terra-default']);
  expect(policy.profiles['codex-only']!.members['brain-base']).toBe('luna-default');
  expect(policy.profiles.hq!.captain.map(s => s.route)).toEqual(['claude-acp', 'terra-default', 'captain.agy-apex', 'grok']);
  expect(policy.profiles['codex-only']!.captain.map(s => s.route)).toEqual(['terra-default', 'sol-default']);
  const units = tasks.map(m => ({ id: m.role, role: m.role, goal: `do ${m.role}` }));
  expect(decomposePrompt('Build Booth Studio', spec, [], policy).user).toContain('- document:');
  const result = parseDecomposition(JSON.stringify({ units }), spec, [], policy, role => role === 'code' ? 'code' : 'document', parseCheck);
  expect(result.refused).toEqual([]);
  expect(result.units.map(u => u.role)).toEqual(['code', 'document', 'verify']);
});

test('one tick splits roles and formed event includes their stage labels and colors', async () => {
  const spec = loaded().spec!;
  const now = new Date('2026-12-07T00:00:00Z');
  const pending = ['code', 'document', 'verify'].map(role => ({ id: `${role}-unit`, role, since: now.toISOString(), files: [`${role}.txt`] }));
  const result = await organTick(spec, null, { pending, members: { convener: 'up', doctor: 'up' }, hands: null }, emptyBoard(), now);
  expect(result.state.slots.map(s => [s.role, s.units])).toEqual([
    ['code', ['code-unit']], ['document', ['document-unit']], ['verify', ['verify-unit']],
  ]);
  const events = organEvents(result.moves, { spec, gen: 1, at: now.toISOString(), seq0: 0, slotRole: id => result.state.slots.find(s => s.id === id)?.role ?? null, units: pending });
  expect(events.find(e => e.type === 'organ.formed')?.depts).toEqual({
    code: { label: 'Build', color: '#5b5bd6', template: 'dev-mission' },
    document: { label: 'Spec', color: '#b4387a', template: 'mice-analyst' },
    verify: { label: 'Check', color: '#0fa3a3', template: 'mission' },
  });
  expect(events.filter(e => e.type === 'assign').map(e => e.tasks)).toEqual([['code-unit'], ['document-unit'], ['verify-unit']]);
});

test('aggregate checks reject overlapping files and preserve coverage', () => {
  const spec = loaded().spec!;
  expect(spec.form.source).toBe('unit-list');
  expect(spec.aggregate?.call).toBe('aggregate@1');
  expect(spec.aggregate?.checks.map(c => c.check)).toEqual(['all-parts-done', 'units-covered', 'no-file-overlap']);
  const parts = [
    { part: 'a', units: ['a'], outcome: 'done', files: ['same'], base: null, evidence: [] },
    { part: 'b', units: ['b'], outcome: 'done', files: ['same'], base: null, evidence: [] },
  ];
  const result = aggregateParts(parts, ['a', 'b'], spec.aggregate!);
  expect(result.outcome).toBe('conflict');
  expect(result.checks.find(c => c.check === 'no-file-overlap')?.ok).toBe(false);
});
