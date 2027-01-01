import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const DOC_FORM_NAMES = [
  'rfc', 'feature-requirements', 'business-requirements', 'ux-requirements', 'deployment', 'decision',
] as const;
export type DocFormName = (typeof DOC_FORM_NAMES)[number];
export type DocFormLanguage = 'ko' | 'en';
export interface DocFormInfo {
  readonly name: DocFormName;
  readonly language: DocFormLanguage;
  readonly source: 'project' | 'bundled';
  readonly path: string;
}

const isFormName = (name: string): name is DocFormName => (DOC_FORM_NAMES as readonly string[]).includes(name);
const bundledPath = (name: DocFormName, language: DocFormLanguage): string => `./templates/${language}/${name}.md`;

async function projectForm(folder: string, name: DocFormName): Promise<string | null> {
  const path = join(folder, 'docs', '_forms', `${name}.md`);
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try { return await handle.readFile('utf8'); } finally { await handle.close(); }
  } catch { return null; }
}

export async function readDocForm(folder: string, name: DocFormName, language: DocFormLanguage): Promise<{ readonly text: string; readonly source: 'project' | 'bundled' }> {
  const project = await projectForm(folder, name);
  if (project !== null) return { text: project, source: 'project' };
  return { text: await Bun.file(new URL(bundledPath(name, language), import.meta.url)).text(), source: 'bundled' };
}

/** Forms are a small discoverable catalogue; a non-markdown project entry is reported, never loaded. */
export async function listDocForms(folder: string): Promise<{ readonly forms: readonly DocFormInfo[]; readonly ignored: readonly string[] }> {
  const ignored: string[] = [];
  const custom = new Set<string>();
  try {
    const names = await readdir(join(folder, 'docs', '_forms'));
    for (const file of names) {
      const stem = file.endsWith('.md') ? file.slice(0, -3) : file.replace(/\.[^.]+$/u, '');
      if (!isFormName(stem)) continue;
      if (!file.endsWith('.md')) { ignored.push(`Ignored form docs/_forms/${file}: forms must be Markdown.`); continue; }
      custom.add(stem);
    }
  } catch { /* no project forms folder */ }
  const forms: DocFormInfo[] = [];
  for (const name of DOC_FORM_NAMES) for (const language of ['ko', 'en'] as const) {
    forms.push({ name, language, source: custom.has(name) ? 'project' : 'bundled', path: custom.has(name) ? `docs/_forms/${name}.md` : `src/design/docs/templates/${language}/${name}.md` });
  }
  return { forms, ignored };
}

export function isDocFormName(value: string): value is DocFormName { return isFormName(value); }
