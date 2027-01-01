import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listDocForms, readDocForm } from './doc-forms.js';
import { newDocument } from './doc-new.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

test('new Korean UX document uses a same-named project form before the bundled form', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doc-forms-')); roots.push(root);
  await mkdir(join(root, 'docs', '_forms'), { recursive: true });
  await writeFile(join(root, 'docs', '_forms', 'ux-requirements.md'), '# 프로젝트 UX\n\n## 한국어 제목\n\n### SCR-project 예시\n');
  const made = await newDocument(root, 'ux', 'ux', 'ko');
  expect(made).toMatchObject({ ok: true, path: 'docs/ux.md' });
  expect(await Bun.file(join(root, 'docs/ux.md')).text()).toContain('SCR-project');
  expect((await readDocForm(root, 'ux-requirements', 'ko')).source).toBe('project');
});

test('forms catalogue lists Korean and English forms and ignores non-markdown entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doc-forms-')); roots.push(root);
  await mkdir(join(root, 'docs', '_forms'), { recursive: true });
  await writeFile(join(root, 'docs', '_forms', 'ux-requirements.txt'), 'not a form');
  const result = await listDocForms(root);
  expect(result.forms).toHaveLength(12);
  expect(result.ignored).toEqual(['Ignored form docs/_forms/ux-requirements.txt: forms must be Markdown.']);
});
