import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { loadProjectContextPolicy, parseProjectContextPolicy, ProjectContextReceptor } from './project-context.js';
import { getProjectKnowledge } from './project-knowledge.js';
import { ProjectStore } from './project-store.js';

let root: string;
const savedState = process.env.ELANOUS_STATE_DIR;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'project-context-unit-'));
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
});
afterAll(() => {
  getProjectKnowledge().close();
  resetElanousConfigDir();
  if (savedState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedState;
  rmSync(root, { recursive: true, force: true });
});

// 출처: 내부 문서 `DESKTOP-SHELL-REDESIGN` §5h — a tiny literal policy (40-char cut · 2 evidence rows) so the cap and the cut show
const doc = (body: Record<string, unknown>) => ({ version: 1, project_context: { instruction_files: ['AGENTS.md'], context_folder: 'context', max_instruction_chars: 40, max_read_rows: 2, ...body } });

test('policy: the shipped file loads · bad values fail closed', () => {
  expect(loadProjectContextPolicy().contextFolder).toBe('context');
  // DESKTOP-DIRECTOR-CHAT — a role folder's personal instruction pair (out of git) is read right after its shared file.
  expect(loadProjectContextPolicy().instructionFiles.slice(0, 4)).toEqual(['AGENTS.md', 'AGENTS.local.md', 'CLAUDE.md', 'CLAUDE.local.md']);
  expect(() => parseProjectContextPolicy(doc({ context_folder: '../up' }))).toThrow('plain names');
  expect(() => parseProjectContextPolicy(doc({ instruction_files: ['/etc/passwd'] }))).toThrow('relative');
  // 출처: 내부 문서 `DESKTOP-SHELL-REDESIGN` §5h — zero rows is refused (fail closed)
  expect(() => parseProjectContextPolicy(doc({ max_read_rows: 0 }))).toThrow('positive integer');
  expect(() => parseProjectContextPolicy({ version: 2 })).toThrow('version');
});

test('receptor: long instruction files are cut · evidence rows are capped · a folderless project reads nothing', () => {
  const policy = parseProjectContextPolicy(doc({}));
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config'), policy });
  const folder = join(root, 'proj');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'AGENTS.md'), 'x'.repeat(100));
  const store = new ProjectStore(join(root, 'config'));
  const project = store.create({ name: 'p', primaryFolder: folder });
  const first = receptor.read(project.id, '', { kind: 'chat', sessionId: 's1' });
  expect(first?.instructions.map((f) => [f.file, f.cut, f.text.endsWith('… (cut)')])).toEqual([['AGENTS.md', true, true]]);
  expect(first?.evidence).toEqual(['Read: AGENTS.md']);
  receptor.read(project.id, '', { kind: 'chat', sessionId: 's2' });
  receptor.read(project.id, '', { kind: 'organ', organ: 'o1' });
  expect(receptor.reads(project.id).map((r) => r.ref)).toEqual(['o1', 's2']);
  const bare = store.create({ name: 'bare' });
  const none = receptor.read(bare.id, 'q', { kind: 'chat', sessionId: 's3' });
  expect(none && { folder: none.folder, files: none.files }).toEqual({ folder: null, files: [] });
  expect(receptor.files(bare.id)).toEqual([]);
  expect(receptor.read('00000000-0000-4000-8000-000000000000', 'q', { kind: 'chat', sessionId: 's4' })).toBeNull();
});

test('receptor: a context/ link that leaves the project is not its context · links are not followed when listing', async () => {
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const outside = join(root, 'other-project-files');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret-plan.md'), '# Secret plan\n\nOther project only.\n');
  writeFileSync(join(outside, 'CONTEXT-INDEX.md'), 'Other project index.\n');
  const folder = join(root, 'linked');
  mkdirSync(folder, { recursive: true });
  symlinkSync(outside, join(folder, 'context'));
  const project = new ProjectStore(join(root, 'config')).create({ name: 'linked', primaryFolder: folder });
  expect(receptor.contextFolder(project.id)).toBeNull();
  expect(receptor.files(project.id)).toEqual([]);
  expect(receptor.ensureRegistered(project.id)).toBe(false);
  expect(receptor.read(project.id, 'secret plan', { kind: 'chat', sessionId: 's5' })?.files).toEqual([]);
  await expect(receptor.addContextFile(project.id, 'x.md', new Uint8Array([120]))).rejects.toThrow('The context folder of this project points outside it.');

  const looped = join(root, 'looped');
  mkdirSync(join(looped, 'context'), { recursive: true });
  writeFileSync(join(looped, 'context', 'a.md'), 'a');
  symlinkSync(join(looped, 'context'), join(looped, 'context', 'again'));
  const p2 = new ProjectStore(join(root, 'config')).create({ name: 'looped', primaryFolder: looped });
  expect(receptor.files(p2.id).map((f) => f.file)).toEqual(['context/a.md']);
});

test('receptor: a context/ folder that disappears takes its passages with it', async () => {
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const folder = join(root, 'vanishing');
  mkdirSync(join(folder, 'context'), { recursive: true });
  writeFileSync(join(folder, 'context', 'menu.md'), '# Menu\n\nThe lunch special is bibimbap.\n');
  const project = new ProjectStore(join(root, 'config')).create({ name: 'vanishing', primaryFolder: folder });
  expect(receptor.read(project.id, 'lunch special bibimbap', { kind: 'chat', sessionId: 'v1' })?.files).toEqual(['context/menu.md']);
  rmSync(join(folder, 'context'), { recursive: true, force: true });
  expect(receptor.read(project.id, 'lunch special bibimbap', { kind: 'chat', sessionId: 'v2' })?.files).toEqual([]);
  expect(getProjectKnowledge().list(project.id)).toEqual([]);
});

test('receptor: recordStepState updates STATE.md, stays idempotent, preserves failures, and scrubs secrets', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const folder = join(root, 'state-proj');
  mkdirSync(folder, { recursive: true });
  const store = new ProjectStore(join(root, 'config'));
  const project = store.create({ name: 'state-proj', primaryFolder: folder });

  // 1. Write a completed step with secrets in goal/summary
  const secret1 = 'sk-ant-api03-SECRETVALUE1234567890';
  const secret2 = 'ghp_1234567890abcdefghijklmnop';
  const res1 = receptor.recordStepState(project.id, {
    stepId: 'turn-1',
    by: 'chat',
    ref: 'sess-1',
    brain: 'claude/sonnet',
    status: 'done',
    goal: `Deploy with ${secret1} and login: alice`,
    summary: `Updated config; token=${secret2} password=hunter2`,
    next: 'Run smoke test',
    files: ['src/app.ts'],
  });
  expect(res1.ok).toBe(true);
  expect(res1.written).toBe(true);

  const note = readFileSync(join(folder, 'STATE.md'), 'utf8');
  expect(note).toContain('# Project State');
  expect(note).toContain('claude/sonnet');
  expect(note).toContain('Run smoke test');
  expect(note).not.toContain(secret1);
  expect(note).not.toContain(secret2);
  expect(note).not.toContain('hunter2');
  expect(note).not.toContain('alice');

  // 2. Idempotency: same stepId twice does not rewrite or duplicate
  const dup = receptor.recordStepState(project.id, {
    stepId: 'turn-1',
    by: 'chat',
    ref: 'sess-1',
    status: 'done',
    summary: 'Duplicate',
  });
  expect(dup).toMatchObject({ ok: true, written: false, reason: 'duplicate-step' });

  // 3. Failure is never recorded as done
  receptor.recordStepState(project.id, {
    stepId: 'turn-2',
    by: 'chat',
    ref: 'sess-1',
    brain: 'codex/gpt-5',
    status: 'failed',
    summary: 'Build failed on missing env',
  });
  const afterFail = readFileSync(join(folder, 'STATE.md'), 'utf8');
  expect(afterFail).toContain('**Last step:** failed (chat · codex/gpt-5)');
  expect(afterFail).toContain('**failed**');

  // 4. Cap at max_state_steps from graphs/policies/project-context.yaml
  for (let i = 3; i <= receptor.policy.maxStateSteps + 1; i++) {
    receptor.recordStepState(project.id, {
      stepId: `turn-${i}`,
      by: 'organ',
      ref: 'org-1',
      status: 'done',
      summary: `Step ${i}`,
    });
  }
  const capped = readFileSync(join(folder, 'STATE.md'), 'utf8');
  expect(capped).toContain(`step:turn-${receptor.policy.maxStateSteps + 1}`);
  expect(capped).toContain('step:turn-2');
  expect(capped).not.toContain('step:turn-1');

  // 5. A new chat / brain reads STATE.md via instructions()
  const instr = receptor.instructions(project.id);
  expect(instr.some((f) => f.file === 'STATE.md' && f.text.includes(`Step ${receptor.policy.maxStateSteps + 1}`))).toBe(true);

  // 6. Symlinked STATE.md is refused
  const outsideFile = join(root, 'outside-target.md');
  writeFileSync(outsideFile, 'do not touch');
  const symFolder = join(root, 'sym-state');
  mkdirSync(symFolder, { recursive: true });
  symlinkSync(outsideFile, join(symFolder, 'STATE.md'));
  const symProj = store.create({ name: 'sym-state', primaryFolder: symFolder });
  expect(receptor.recordStepState(symProj.id, { by: 'chat', ref: 's', status: 'done', summary: 'x' })).toEqual({ ok: false, reason: 'unsafe-state-path' });
  expect(readFileSync(outsideFile, 'utf8')).toBe('do not touch');
});

test('receptor: preserves hand-written STATE.md notes when recording a step', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const folder = join(root, 'manual-state-proj');
  mkdirSync(folder, { recursive: true });
  const project = new ProjectStore(join(root, 'config')).create({ name: 'manual-state-proj', primaryFolder: folder });
  writeFileSync(join(folder, 'STATE.md'), '# Project State\n\n- **Updated:** 2026-12-30T00:00:00.000Z\n\n## Hand-written notes\nKeep this note across chats.\n\n## Recent steps\n- [old] **done** (chat · old · ref:old) — Result: old\n');

  const result = receptor.recordStepState(project.id, {
    stepId: 'preserve-note',
    by: 'chat',
    ref: 'session-preserve',
    status: 'done',
    summary: 'Recorded a new step',
  });
  const state = readFileSync(join(folder, 'STATE.md'), 'utf8');

  expect(result).toMatchObject({ ok: true, written: true });
  expect(state).toContain('## Hand-written notes');
  expect(state).toContain('Keep this note across chats.');
  expect(state).toContain('step:preserve-note');
});

test("receptor: a STATE.md that Elanous did not begin stays byte for byte; its own is made and updated", () => {
  const { chmodSync, readFileSync, readdirSync } = require('node:fs') as typeof import('node:fs');
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const folder = join(root, 'own-state-file'), file = join(folder, 'STATE.md');
  mkdirSync(folder, { recursive: true });
  const project = new ProjectStore(join(root, 'config')).create({ name: 'own-state-file', primaryFolder: folder });
  const record = (summary: string) => receptor.recordStepState(project.id, { by: 'chat', ref: 'own', status: 'done', summary });
  const tasks = '# Bakery\n\nOpen points:\n\n- [ ] order flour\n- [x] call the landlord\n- [Price list](prices.md)\n\n```md\n- [ ] sample\n```\n';
  const diary = `# Diary\n\n${Array.from({ length: 400 }, (_, i) => `Day ${i + 1}: sold ${i} loaves of bread.`).join('\n')}\n`;
  expect(diary.length).toBe(13_791);
  for (const own of [tasks, diary, '# Project State\n\n- [ ] a title like ours\n', '']) {
    writeFileSync(file, own);
    expect(record('x')).toMatchObject({ ok: true, written: false, reason: 'not-our-file' });
    expect(readFileSync(file, 'utf8')).toBe(own);
  }
  writeFileSync(file, tasks);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    chmodSync(file, 0o000); // cannot be read
    expect(record('x')).toMatchObject({ written: false });
    chmodSync(file, 0o644);
    expect(readFileSync(file, 'utf8')).toBe(tasks);
  }
  expect(readdirSync(folder)).toEqual(['STATE.md']);
  rmSync(file);
  mkdirSync(file); // a folder of that name
  expect(record('x').written).toBeUndefined();
  rmSync(file, { recursive: true });
  for (const summary of ['one', 'two']) {
    expect(record(summary)).toMatchObject({ ok: true, written: true });
    expect(readFileSync(file, 'utf8')).toContain(`Result: ${summary}`);
  }
  expect(readFileSync(file, 'utf8')).toContain('Result: one');
});

test('receptor: the rule files of a project are read and never written', () => {
  const { existsSync, readFileSync, statSync } = require('node:fs') as typeof import('node:fs');
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const folder = join(root, 'own-rule-files');
  mkdirSync(folder, { recursive: true });
  const project = new ProjectStore(join(root, 'config')).create({ name: 'own-rule-files', primaryFolder: folder });
  // empty lines, two equal lines and two code fences: a tidied copy would lose them
  const own = '# Rules\n\n```sh\nmake\n```\n\n```sh\nmake test\n```\n';
  writeFileSync(join(folder, 'AGENTS.md'), own);
  const before = statSync(join(folder, 'AGENTS.md'));
  getProjectKnowledge().writeInstructions(project.id, 'Panel rule.');
  const first = receptor.read(project.id, 'anything', { kind: 'chat', sessionId: 's1' })!;
  expect(first.block).toContain('make test');
  expect(first.block).toContain('Panel rule.');
  getProjectKnowledge().writeInstructions(project.id, '');
  expect(receptor.read(project.id, 'anything', { kind: 'chat', sessionId: 's1' })!.block).not.toContain('Panel rule.');
  receptor.instructions(project.id);
  receptor.files(project.id);
  expect(readFileSync(join(folder, 'AGENTS.md'), 'utf8')).toBe(own);
  expect(statSync(join(folder, 'AGENTS.md')).mode).toBe(before.mode);
  expect(existsSync(join(folder, 'CLAUDE.md'))).toBe(false);
  expect(existsSync(join(folder, '.elanous', 'project-instructions.md'))).toBe(false);
});

test('STATE-NOTE-KEEPS-ADDED-NOTES: preserves appended text exactly across two chat lines', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const receptor = new ProjectContextReceptor({ configRoot: join(root, 'config') });
  const folder = join(root, 'added-state-notes');
  mkdirSync(folder, { recursive: true });
  const project = new ProjectStore(join(root, 'config')).create({ name: 'added-state-notes', primaryFolder: folder });
  const path = join(folder, 'STATE.md');
  const step = (id: string) => receptor.recordStepState(project.id, {
    stepId: id, by: 'chat', ref: 'session', status: 'done', summary: `Chat ${id}`,
  });
  expect(step('one')).toMatchObject({ ok: true, written: true });
  const added = '\n## Personal notes\n- [ ] task\n- [link](https://example.com)\n```md\n- [x] code\n```\n' + 'a'.repeat(9000) + '\n\n';
  writeFileSync(path, readFileSync(path, 'utf8') + added);
  for (const id of ['two', 'three']) {
    expect(step(id)).toMatchObject({ ok: true, written: true });
    const state = readFileSync(path, 'utf8');
    expect(state.endsWith(added)).toBe(true);
    expect(state).toContain(`step:${id}`);
  }
});
