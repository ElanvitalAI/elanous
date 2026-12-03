// DESKTOP-PROJECT-KNOWLEDGE — simulation: one desktop owner, two project folders, the Project panel API, two chats.
// Literal expectations only (file names, sentences and citations are written here, not derived from the product).
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { handleProjectKnowledge } from '../nexus/api/project-knowledge-route.js';
import { createSession } from '../session/index.js';
import { getProjectKnowledge } from './project-knowledge.js';
import { ProjectStore } from './project-store.js';
import { resolveSessionProjectContext, resolveSessionProjectKnowledge } from './session-context.js';
import { projectTabs, replaceInstructionLine } from '../../apps/pwa/src/lib/project-living.js';

let root: string;
const saved = { session: process.env.ELANOUS_SESSION_ROOT, state: process.env.ELANOUS_STATE_DIR };

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'project-knowledge-sim-'));
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
});
afterAll(() => {
  getProjectKnowledge().close();
  resetElanousConfigDir();
  for (const [key, value] of [['ELANOUS_SESSION_ROOT', saved.session], ['ELANOUS_STATE_DIR', saved.state]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown, roots?: string[]): Promise<{ status: number; json: any }> {
  const req = new Request(`http://nexus.test${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleProjectKnowledge(req, new URL(req.url).pathname, roots ? { folderRoots: roots } : {});
  return { status: res.status, json: await res.json() };
}

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

test('two desktop projects: each chat answers from its own files with citations, never from the other', async () => {
  const lawFolder = join(root, 'Acme Legal');
  const cafeFolder = join(root, 'Bistro');
  mkdirSync(join(cafeFolder, 'recipes'), { recursive: true });
  mkdirSync(lawFolder, { recursive: true });
  const projects = new ProjectStore(join(root, 'config'));
  const law = projects.create({ name: 'Acme Legal', primaryFolder: lawFolder });
  const cafe = projects.create({ name: 'Bistro', primaryFolder: cafeFolder });

  // Project panel — instructions and drag & drop in the legal project.
  expect((await call('PUT', `/v1/projects/${law.id}/knowledge/instructions`, { text: 'Cite the contract clause number.' })).status).toBe(200);
  const upload = await call('POST', `/v1/projects/${law.id}/knowledge/files`, {
    name: 'supply-contract.md',
    contentBase64: b64('# Supply contract\n## Clause 7\nThe supplier must deliver within 14 business days.\n## Clause 9\nLate delivery costs 2% per week.\n'),
  });
  expect(upload.status).toBe(201);
  expect(upload.json.entry).toMatchObject({ name: 'supply-contract.md', status: 'indexed', type: 'file', origin: 'upload' });

  // Bistro adds a folder from inside its project folder; a folder outside every allowed root is refused.
  writeFileSync(join(cafeFolder, 'recipes', 'soup.md'), 'The house soup uses roasted pumpkin and ginger.\n');
  writeFileSync(join(cafeFolder, 'recipes', 'delivery.txt'), 'We deliver within 3 km of the shop.\n');
  const folder = await call('POST', `/v1/projects/${cafe.id}/knowledge/files`, { path: join(cafeFolder, 'recipes') }, [join(root, 'nowhere')]);
  expect(folder.status).toBe(201);
  expect(folder.json.entry).toMatchObject({ name: 'recipes', type: 'folder', files: 2, status: 'indexed' });
  const outside = await call('POST', `/v1/projects/${cafe.id}/knowledge/files`, { path: lawFolder }, [join(root, 'nowhere')]);
  expect(outside.status).toBe(403);
  expect(outside.json.error).toBe('This location is outside the folders Elanous may read. Drop the file instead.');

  // Panel view: totals and limits for the UI.
  const panel = await call('GET', `/v1/projects/${law.id}/knowledge`);
  expect(panel.json.instructions).toBe('Cite the contract clause number.');
  expect(panel.json.entries.map((e: { name: string }) => e.name)).toEqual(['supply-contract.md']);
  expect(panel.json.totals.files).toBe(1);
  expect(panel.json.limits.maxFileLabel).toBe('20 MB');

  // Two chats, one per project.
  const lawChat = createSession({ projectId: law.id });
  const cafeChat = createSession({ projectId: cafe.id });

  const lawTurn = resolveSessionProjectKnowledge(lawChat.id, 'How many days does the supplier have to deliver?')!;
  expect(lawTurn).toContain('[1] supply-contract.md · lines 1–5');
  expect(lawTurn).toContain('The supplier must deliver within 14 business days.');
  expect(lawTurn).not.toContain('3 km');
  expect(resolveSessionProjectContext(lawChat.id)!.instructions)
    .toBe('Project instructions (set in the Elanous Project panel):\nCite the contract clause number.');

  const cafeTurn = resolveSessionProjectKnowledge(cafeChat.id, 'How far do you deliver?')!;
  expect(cafeTurn).toContain('recipes/delivery.txt · line 1');
  expect(cafeTurn).toContain('We deliver within 3 km of the shop.');
  expect(cafeTurn).not.toContain('14 business days');
  expect(resolveSessionProjectContext(cafeChat.id)!.instructions).toBeUndefined();

  // The panel's «Test a question» box shows exactly what a turn would get.
  const search = await call('GET', `/v1/projects/${cafe.id}/knowledge/search?q=${encodeURIComponent('pumpkin soup')}`);
  expect(search.json.hits[0]).toMatchObject({ name: 'recipes/soup.md', citation: 'recipes/soup.md · line 1' });

  // Forgetting a project instruction changes the next turn without affecting the other project.
  expect(projectTabs([])).toEqual(['Chat']);
  expect(projectTabs([{ blocks: [{ kind: 'tool_diff' }] }])).toEqual(['Chat', 'Changes']);
  const forgotten = replaceInstructionLine(panel.json.instructions, 0, '');
  expect(forgotten).toBe('');
  expect((await call('PUT', `/v1/projects/${law.id}/knowledge/instructions`, { text: forgotten })).status).toBe(200);
  expect(resolveSessionProjectContext(lawChat.id)!.instructions).toBeUndefined();
  expect(resolveSessionProjectKnowledge(lawChat.id, 'How many days does the supplier have to deliver?')).toContain('14 business days');

  // Removing the contract empties the legal chat's retrieval; the bistro is untouched.
  const id = panel.json.entries[0].id as string;
  expect((await call('DELETE', `/v1/projects/${law.id}/knowledge/files/${id}`)).status).toBe(200);
  expect(resolveSessionProjectKnowledge(lawChat.id, 'How many days does the supplier have to deliver?')).toBeUndefined();
  expect(resolveSessionProjectKnowledge(cafeChat.id, 'How far do you deliver?')).toContain('We deliver within 3 km of the shop.');

  // Unknown project → 404 in English.
  const missing = await call('GET', '/v1/projects/00000000-0000-4000-8000-000000000000/knowledge');
  expect(missing).toEqual({ status: 404, json: { error: 'Project not found.' } });
});
