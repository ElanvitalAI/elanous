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
  expect(policy.profiles.hq!.captain.map(s => s.route)).toEqual(['claude-acp', 'terra-default', 'captain.agy-apex', 'grok']);
  expect(policy.profiles['codex-only']!.captain.map(s => s.route)).toEqual(['terra-default', 'sol-default']);
  expect(policy.profiles['codex-only']!.members).toMatchObject({ 'claude-acp': 'terra-default', 'gemini-acp': 'luna-default' });
  // 출처: 내부 문서 `ELAN-STAGE-UX` §9 — auto = codex-only when the person configured only the Codex subscription (고객사 직원)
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

function longFixture(): string {
  const folder = join(dir, 'long'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# index\n`context/design.md`\n');
  const lines = Array.from({ length: 172 }, (_, i) => `filler line ${i + 1} ${'x'.repeat(45)}`);
  lines[0] = '# Design'; lines[69] = '## 4a Engine adapter'; lines[70] = 'adapter contract'; lines[100] = '## §4d Models';
  writeFileSync(join(folder, 'context/design.md'), lines.join('\n'));
  return folder;
}

test('a mission naming §4a reads the late section with its original line number', () => {
  const folder = longFixture();
  const ctx = projectContext(folder, policy, 'implement §4a');
  expect(decomposePrompt('implement §4a', spec, ctx, policy).user).toContain('70| ## 4a Engine adapter');
});

test('Korean particles after section numbers select both late sections instead of the head', () => {
  const folder = join(dir, 'korean-numbers'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/design.md`');
  writeFileSync(join(folder, 'context/design.md'), '# Unrelated\n' + 'filler\n'.repeat(3000) + '### 4a. Alpha\nfirst\n### 4d. Delta\nsecond');
  const file = projectContext(folder, policy, '§4a와 §4d를 구현')[1]!;
  expect(file.sections?.map(s => s.heading)).toEqual(['### 4a. Alpha', '### 4d. Delta']);
  expect(file.lines).toContain('first');
  expect(file.lines).toContain('second');
});

test('section numbers match regardless of case on either side', () => {
  const folder = join(dir, 'number-case'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/design.md`');
  writeFileSync(join(folder, 'context/design.md'), '# Unrelated\n' + 'filler\n'.repeat(3000) + '### 4a. Alpha\nfirst\n### 4D. Delta\nsecond');
  expect(projectContext(folder, policy, '§4A')[1]!.sections?.map(s => s.heading)).toEqual(['### 4a. Alpha']);
  expect(projectContext(folder, policy, '§4d')[1]!.sections?.map(s => s.heading)).toEqual(['### 4D. Delta']);
});

test('a parent truncated at a child heading does not hide the child body', () => {
  const folder = join(dir, 'nested-truncated'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/design.md`');
  const parent = '## §4a Parent'; const child = '### §4a Child';
  writeFileSync(join(folder, 'context/design.md'), [parent, child, 'child body', 'child details'].join('\n'));
  const bounded = { ...policy, context: { ...policy.context, sectionBytes: Buffer.byteLength(`${parent}\n${child}`), fileBytes: 200 } };
  const file = projectContext(folder, bounded, '§4a')[1]!;
  expect(file.lines).toEqual([parent, child, 'child body', 'child details']);
  expect(file.lineNumbers).toEqual([1, 2, 3, 4]);
  expect(Buffer.byteLength(file.lines.join('\n'))).toBeLessThanOrEqual(bounded.context.fileBytes);
});

test('a higher-ranked child does not hide the rest of its selected parent', () => {
  const folder = join(dir, 'nested-remainder'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/file.md`');
  writeFileSync(join(folder, 'context/file.md'), '## Parent engine\nparent before\n### §4a Child\nchild body\nparent after child\n### Other nested\nother nested body');
  const file = projectContext(folder, policy, 'engine §4a')[1]!;
  expect(file.lines).toEqual(['## Parent engine', 'parent before', '### §4a Child', 'child body', 'parent after child', '### Other nested', 'other nested body']);
  expect(file.lineNumbers).toEqual([1, 2, 3, 4, 5, 6, 7]);
});

test('section 10 is distinct from section 1 and dotted Latin suffixes match', () => {
  const folder = join(dir, 'number-boundaries'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/design.md`');
  writeFileSync(join(folder, 'context/design.md'), '# Unrelated\n### 1. One\none\n### 10. Ten\nten\n### 4ab.2cd. Nested\nnested');
  const ten = projectContext(folder, policy, '§10')[1]!;
  expect(ten.sections?.map(s => s.heading)).toEqual(['### 10. Ten']);
  expect(ten.lines).not.toContain('one');
  const nested = projectContext(folder, policy, '§4ab.2cd를 구현')[1]!;
  expect(nested.sections?.map(s => s.heading)).toEqual(['### 4ab.2cd. Nested']);
});

test('overlapping parent and truncated child emit each original line once and cite exactly what was shown', () => {
  const folder = join(dir, 'overlap'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/design.md`');
  writeFileSync(join(folder, 'context/design.md'), '# Intro\n## Engine parent\nparent text\n### §4a Engine child\n' + 'contract '.repeat(20) + '\n## Other\nend');
  const bounded = { ...policy, context: { ...policy.context, sectionBytes: 50, fileBytes: 100 } };
  const ctx = projectContext(folder, bounded, 'Engine §4a');
  const file = ctx.find(c => c.file === 'context/design.md')!;
  const prompt = decomposePrompt('Engine §4a', spec, ctx, bounded).user;
  expect(file.lineNumbers).toEqual([2, 3, 4, 5]);
  expect(prompt.match(/^4\| /gmu)).toHaveLength(1);
  expect(prompt.match(/^5\| /gmu)).toHaveLength(1);
  expect(file.lines[3]).not.toBe('contract '.repeat(20));
  const d = parseDecomposition(JSON.stringify({ cites: ['context/design.md:5'] }), spec, ctx, bounded, () => 'code', parseCheck);
  expect(d.cites).toEqual(['context/design.md:5']);
  expect(citedLines(d.cites, ctx)).toEqual([{ cite: 'context/design.md:5', text: file.lines[3]! }]);
  expect(prompt).toContain(`5| ${file.lines[3]}`);
  expect(Buffer.byteLength(file.lines.join('\n'))).toBeLessThanOrEqual(bounded.context.fileBytes);

  const parentFirst = { ...bounded, context: { ...bounded.context, sectionBytes: 80, fileBytes: 160 } };
  const parentCtx = projectContext(folder, parentFirst, 'Engine');
  const parent = parentCtx.find(c => c.file === 'context/design.md')!;
  const parentPrompt = decomposePrompt('Engine', spec, parentCtx, parentFirst).user;
  expect(parent.lineNumbers).toEqual([2, 3, 4, 5]);
  expect(parentPrompt.match(/^5\| /gmu)).toHaveLength(1);
  expect(parent.lines[3]).not.toBe('contract '.repeat(20));
  expect(citedLines(['context/design.md:5'], parentCtx)).toEqual([{ cite: 'context/design.md:5', text: parent.lines[3]! }]);
  expect(parentPrompt).toContain(`5| ${parent.lines[3]}`);
  expect(Buffer.byteLength(parent.lines.join('\n'))).toBeLessThanOrEqual(parentFirst.context.fileBytes);
});

test('a selected parent includes nested headings until the next peer within both budgets', () => {
  const folder = longFixture();
  const path = join(folder, 'context/design.md');
  const lines = Array.from({ length: 172 }, (_, i) => `filler ${i + 1}`);
  lines[0] = '# Design'; lines[69] = '## §4a Engine'; lines[70] = 'parent text';
  lines[71] = '### 구현'; lines[72] = 'nested adapter contract'; lines[73] = '#### Details';
  lines[74] = 'nested details'; lines[75] = '## §4b Next'; lines[76] = 'outside section';
  writeFileSync(path, lines.join('\n'));
  const bounded = { ...policy, context: { ...policy.context, sectionBytes: 160, fileBytes: 160 } };
  const ctx = projectContext(folder, bounded, '§4a');
  const file = ctx.find(c => c.file === 'context/design.md')!;
  expect(file.lines).toContain('nested adapter contract');
  expect(file.lines).toContain('nested details');
  expect(file.lines).not.toContain('## §4b Next');
  expect(file.sections?.[0]).toMatchObject({ startLine: 70, endLine: 75 });
  expect(file.sections!.every(s => s.bytes <= bounded.context.sectionBytes)).toBe(true);
  expect(Buffer.byteLength(file.lines.join('\n'))).toBeLessThanOrEqual(bounded.context.fileBytes);
  const result = parseDecomposition(JSON.stringify({ units: [], cites: ['context/design.md:73', 'context/design.md:75', 'context/design.md:76'] }), spec, ctx, policy, () => 'code', parseCheck);
  expect(result.cites).toEqual(['context/design.md:73', 'context/design.md:75']);
  expect(result.refusedCites).toEqual(['context/design.md:76']);
  expect(citedLines(result.cites, ctx)).toEqual([{ cite: 'context/design.md:73', text: 'nested adapter contract' }, { cite: 'context/design.md:75', text: 'nested details' }]);
});

test('selected section citations use original lines and reject unseen lines', () => {
  const folder = longFixture();
  const ctx = projectContext(folder, policy, '§4a');
  const file = ctx.find(c => c.file === 'context/design.md')!;
  expect(file.sections?.[0]?.startLine).toBe(70);
  const answer = JSON.stringify({ units: [], cites: ['context/design.md:70', 'context/design.md:71', 'context/design.md:1'] });
  const result = parseDecomposition(answer, spec, ctx, policy, () => 'code', parseCheck);
  expect(result.cites).toEqual(['context/design.md:70', 'context/design.md:71']);
  expect(result.refusedCites).toEqual(['context/design.md:1']);
  expect(citedLines(result.cites, ctx)).toEqual([{ cite: 'context/design.md:70', text: '## 4a Engine adapter' }, { cite: 'context/design.md:71', text: 'adapter contract' }]);
});

test('zero overlap preserves the head and malformed markdown falls back with a reason', () => {
  const folder = join(dir, 'fallback'); mkdirSync(join(folder, 'context'), { recursive: true });
  const text = '# Alpha\n' + 'abcdefghijklmnop\n'.repeat(200);
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/file.md`');
  writeFileSync(join(folder, 'context/file.md'), text);
  const ctx = projectContext(folder, policy, 'zyxwv');
  expect(ctx[1]!.lines).toEqual(text.slice(0, policy.context.headBytes).split('\n'));
  expect(ctx[1]!.sections).toEqual([]);
  const unicode = '# Alpha\n' + '한'.repeat(2000);
  writeFileSync(join(folder, 'context/file.md'), unicode);
  const unicodePolicy = { ...policy, context: { ...policy.context, fileBytes: 10000 } };
  expect(projectContext(folder, unicodePolicy, 'zyxwv')[1]!.lines).toEqual(unicode.slice(0, policy.context.headBytes).split('\n'));
  writeFileSync(join(folder, 'context/file.md'), '# Alpha\n```\n## §4a\n');
  const bad = projectContext(folder, policy, '§4a')[1]!;
  expect(bad.lines).toEqual(['# Alpha', '```', '## §4a', '']);
  expect(bad.fallbackReason).toBe('section split failed: unclosed code fence');
});

test('graphs/policies/elan-captain.yaml budgets bound each selected section and the whole file', () => {
  const shipped = loadCaptainPolicy(join(import.meta.dir, '../../../graphs/policies/elan-captain.yaml'));
  const { sectionBytes, fileBytes } = shipped.context;
  expect(sectionBytes).toBe(2400);
  expect(fileBytes).toBe(4800);
  const folder = join(dir, 'shipped-budget'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/file.md`');
  writeFileSync(join(folder, 'context/file.md'), [1, 2, 3].map(n => `## engine ${n}\n${'x'.repeat(fileBytes)}`).join('\n'));
  const file = projectContext(folder, shipped, 'engine')[1]!;
  expect(file.sections?.map(s => s.bytes)).toEqual([sectionBytes, fileBytes - sectionBytes - 1]);
  expect(Buffer.byteLength(file.lines.join('\n'))).toBe(fileBytes);
});

test('number matches outrank word matches and byte budgets include Unicode and section separators', () => {
  const folder = join(dir, 'budget'); mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Index\n`context/file.md`');
  writeFileSync(join(folder, 'context/file.md'), '# engine renderer\n' + '한'.repeat(100) + '\n## §4a other\n' + '가'.repeat(100) + '\n## renderer again\n' + '나'.repeat(100));
  const small = { ...policy, context: { ...policy.context, sectionBytes: 55, fileBytes: 80 } };
  const file = projectContext(folder, small, 'engine renderer §4a')[1]!;
  expect(file.sections?.find(s => s.startLine === 3)?.bytes).toBe(53);
  expect(file.sections?.every(s => s.bytes <= small.context.sectionBytes)).toBe(true);
  expect(Buffer.byteLength(file.lines.join('\n'))).toBeLessThanOrEqual(small.context.fileBytes);
  expect(file.lines.join('\n')).not.toContain('�');
  writeFileSync(join(folder, 'context/file.md'), '# Intro\n## §4a engine\nbody');
  const tiny = { ...policy, context: { ...policy.context, sectionBytes: 0.5 } };
  const fallback = projectContext(folder, tiny, '§4a')[1]!;
  expect(fallback.fallbackReason).toBe('section selection failed: byte budget too small');
  expect(fallback.lines[0]).toBe('# Intro');
});

test('captain preserves explicit slice files and refuses malformed inventories', () => {
  const unit = { id: 'scoped', role: 'part', goal: 'Write a scratch note', files: ['docs/scratch/note.md'] };
  const read = (u: unknown) => parseDecomposition(JSON.stringify({ units: [u] }), spec, [], policy, () => 'code', parseCheck);
  expect(read(unit).units[0]?.files).toEqual(['docs/scratch/note.md']);
  expect(read({ ...unit, files: [42] }).refused).toEqual(['unit scoped: files must be explicit paths']);
});
