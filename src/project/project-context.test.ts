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
