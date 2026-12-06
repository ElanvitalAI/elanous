// ELAN-CAPTAIN-DECOMPOSE — the captain's split, checked against the organ and what it was shown (pure parts).
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCheck } from '../../copilot/goal';
import { citedLines, decomposePrompt, loadCaptainPolicy, parseDecomposition, pickProfile, projectContext } from './captain-decompose';

const dir = mkdtempSync(join(tmpdir(), 'captain-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const policy = loadCaptainPolicy();
const spec = { id: 'dev-mission', members: [{ role: 'convener', kind: 'resident' }, { role: 'part', kind: 'task', template: 'dev-mission', duty: 'one part to done', brain: 'brain-high' }] } as never;

test('the shipped policy: hq thinks with opus first · codex-only with terra then sol, members mapped to codex routes', () => {
  expect(policy.profiles.hq!.captain.map(s => s.route)).toEqual(['claude-acp', 'terra-default']);
  expect(policy.profiles['codex-only']!.captain.map(s => s.route)).toEqual(['terra-default', 'sol-default']);
  expect(policy.profiles['codex-only']!.members).toMatchObject({ 'claude-acp': 'terra-default', 'gemini-acp': 'luna-default' });
  // 출처: 내부 문서 `ELAN-STAGE-UX` §9 — auto = codex-only when the person configured only the Codex subscription (경동기획 직원)
  expect(pickProfile('auto', ['openai-codex'], policy)).toBe('codex-only');
  expect(pickProfile('auto', ['openai-codex', 'claude'], policy)).toBe('hq');
  expect(pickProfile('hq', ['openai-codex'], policy)).toBe('hq');
});

test('the captain reads the index and the files it links · its units are checked · cites name only lines it was shown', () => {
  const folder = join(dir, 'booth'); mkdirSync(join(folder, 'context', 'class-reply'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# index\n| 수업 2027-01-04 | `context/class-reply/final-email.md` §2 |\n');
  writeFileSync(join(folder, 'context', 'class-reply', 'final-email.md'), '# final\n2027-01-04 3시간(170분)\n');
  const ctx = projectContext(folder, policy);
  expect(ctx.map(c => c.file)).toEqual(['CONTEXT-INDEX.md', 'context/class-reply/final-email.md']);
  expect(decomposePrompt('Booth Studio M2', spec, ctx, policy).user).toContain('2| 2027-01-04 3시간(170분)');
  const answer = JSON.stringify({ units: [
    { id: 'glb-place', role: 'part', title: 'GLB placement', goal: 'place the GLB at real size' },
    { id: 'glb-place', role: 'part', title: 'dup', goal: 'x' },
    { id: 'design', role: 'designer', title: 'no such role', goal: 'x' },
    { id: 'unsafe', role: 'part', title: 'bad check', goal: 'x', checks: [{ id: 'c', kind: 'file', path: '../../etc/passwd' }] },
  ], cites: ['context/class-reply/final-email.md:2', 'context/class-reply/final-email.md:99', 'nowhere.md:1'], why: 'two parts' });
  const d = parseDecomposition(`here:\n${answer}`, spec, ctx, policy, () => 'code', parseCheck);
  expect(d.units).toEqual([{ id: 'glb-place', role: 'part', title: 'GLB placement', goal: 'place the GLB at real size', doneWhen: ['probe:mission-done'] }]);
  expect(d.refused).toEqual(['unit glb-place: duplicate id', 'unit design: role «designer» is not a task member of dev-mission', 'unit unsafe: a check is not a safe copilot check']);
  expect(d.cites).toEqual(['context/class-reply/final-email.md:2']);
  expect(d.refusedCites).toEqual(['context/class-reply/final-email.md:99', 'nowhere.md:1']);
  expect(citedLines(d.cites, ctx)).toEqual([{ cite: 'context/class-reply/final-email.md:2', text: '2027-01-04 3시간(170분)' }]);
  expect(parseDecomposition('no json at all', spec, ctx, policy, () => 'code', parseCheck).refused).toEqual(['no units in the answer']);
});
