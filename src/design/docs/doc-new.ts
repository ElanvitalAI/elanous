import { readFile } from 'node:fs/promises';
import { createDoc } from './doc-files.js';
import { readDocForm, type DocFormName } from './doc-forms.js';

const forms = {
  requirements: '.md', rfc: '.md', ux: '.md', deployment: '.md',
  'feature-requirements': '.md', 'business-requirements': '.md', decision: '.md',
  sequence: '.mmd', class: '.mmd', state: '.mmd', er: '.mmd',
  drawing: '.excalidraw', board: '.board.excalidraw', canvas: '.canvas',
} as const;
type Form = keyof typeof forms;

/** Atomically adds a new document, retrying names without overwriting any file. */
export async function newDocument(folder: string, kind: unknown, name: unknown, language: unknown) {
  if (typeof kind !== 'string' || !Object.hasOwn(forms, kind) || typeof name !== 'string' || !name.trim() || name.includes('/') || name.includes('\\') || name.includes('..') || /[\x00-\x1f]/u.test(name)) return { ok: false as const, reason: 'bad-request' };
  const form = kind as Form, extension = forms[form];
  const base = name.trim();
  const formName = form === 'requirements' ? 'feature-requirements' : form === 'ux' ? 'ux-requirements' : form;
  const text = form === 'drawing' || form === 'board' ? JSON.stringify({ type: 'excalidraw', version: 2, source: 'elanous', elements: [], appState: {}, files: {} }) // not-policy: Excalidraw file format version
    : form === 'canvas' ? JSON.stringify({ nodes: [], edges: [] })
    : ['rfc', 'feature-requirements', 'business-requirements', 'ux-requirements', 'deployment', 'decision'].includes(formName)
      ? (await readDocForm(folder, formName as DocFormName, language === 'ko' ? 'ko' : 'en')).text
      : await readFile(new URL(`./templates/${form}${extension === '.md' ? `.${language === 'ko' ? 'ko' : 'en'}` : ''}${extension}`, import.meta.url), 'utf8');
  // not-policy: cap collision retries to keep a request bounded.
  for (let n = 1; n <= 10000; n++) {
    const path = `docs/${base}${n === 1 ? '' : ` ${n}`}${extension}`;
    const result = await createDoc(folder, path, text);
    if (result.ok) return { ...result, path };
    if (result.reason !== 'exists') return result;
  }
  return { ok: false as const, reason: 'exists' };
}
