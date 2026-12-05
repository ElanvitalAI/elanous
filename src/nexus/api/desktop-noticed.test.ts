// DESKTOP-NOTICED-CROSS-PROJECT — real stores end to end: project A's session → proposal for project B → Home Noticed →
// Use writes into B's project memory (the instructions «What Elanous knows here» reads) · Ignore is learned · events are logged.
// Expectations are literals written from the fixture below, never from product constants.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { generateCrossProjectProposals, ingestExternalCliSessions } from '../../context-bus/cross-project-memory.js';
import { createProject } from '../../project/project-store.js';
import { getProjectKnowledge } from '../../project/project-knowledge.js';
import { handleDesktopHome } from './desktop-home-route.js';
import { handleDesktopNoticed, liveNoticedDeps, readNoticedEvents } from './desktop-noticed.js';
import { handleProjectKnowledge } from './project-knowledge-route.js';

const MEMORY = 'Decision: Excel payroll CSV export requires UTF-8 BOM to prevent corruption.';
let root: string;
let stateRoot: string;
let target: string;
const saved = { state: process.env.ELANOUS_STATE_DIR };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'desktop-noticed-'));
  stateRoot = join(root, 'state');
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_STATE_DIR = stateRoot;
  const sessions = join(root, 'sessions');
  const source = join(root, 'invoice');
  target = join(root, 'payroll');
  for (const dir of [sessions, source, target]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(sessions, 'invoice.jsonl'), [
    JSON.stringify({ type: 'session_meta', payload: { id: 'invoice-session', cwd: source } }),
    JSON.stringify({ type: 'response_item', payload: { role: 'assistant', content: MEMORY } }),
  ].join('\n') + '\n');
  ingestExternalCliSessions(stateRoot, { codexRoots: [sessions], claudeRoots: [] });
});
afterEach(() => {
  getProjectKnowledge().close();
  resetElanousConfigDir();
  if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
  rmSync(root, { recursive: true, force: true });
});

const propose = () => generateCrossProjectProposals({ stateRoot, targetProjectPath: target, contextText: 'Excel payroll CSV export', now: new Date('2026-12-05T00:00:00.000Z') });
const home = async (project?: string) => {
  const live = liveNoticedDeps(stateRoot);
  const res = await handleDesktopHome(new Request(`http://x/v1/desktop/home${project ? `?project=${project}` : ''}`), {
    authorize: () => true, listOpenDecisions: async () => [], stateRoot,
    listCrossProjectProposals: live.listProposals, resolveProjectId: live.resolveProjectId,
  });
  return (await res.json() as { noticed: { source: string | null; items: Array<{ id: string; targetProject: { id: string | null } }> } }).noticed;
};
const act = (id: string, action: string, projectId?: string) => handleDesktopNoticed(
  new Request('http://x/v1/desktop/noticed', { method: 'POST', body: JSON.stringify({ id, action, ...(projectId ? { projectId } : {}) }) }),
  { ...liveNoticedDeps(stateRoot), authorize: () => true },
);

test('Use: the suggestion lands in project B memory (what its aside shows) and is logged once; it leaves Home', async () => {
  const b = createProject({ name: 'payroll', primaryFolder: target });
  propose();
  const noticed = await home();
  expect(noticed.items).toHaveLength(1);
  expect(noticed.items[0]!.targetProject.id).toBe(b.id);

  const used = await act(noticed.items[0]!.id, 'use');
  expect(used.status).toBe(200);
  // The project panel/aside reads this very route.
  const view = await (await handleProjectKnowledge(new Request(`http://x/v1/projects/${b.id}/knowledge`), `/v1/projects/${b.id}/knowledge`)).json() as { instructions: string };
  expect(view.instructions).toBe(`From invoice: ${MEMORY}`);

  expect((await act(noticed.items[0]!.id, 'use')).status).toBe(200); // idempotent — the line is not doubled
  expect(getProjectKnowledge().readInstructions(b.id)).toBe(`From invoice: ${MEMORY}`);
  expect((await home()).items).toHaveLength(0);
  expect(readNoticedEvents(stateRoot).map((e) => e.kind)).toEqual(['suggested', 'used', 'used']);
});

test('Use keeps what the person already wrote in B memory', async () => {
  const b = createProject({ name: 'payroll', primaryFolder: target });
  getProjectKnowledge().writeInstructions(b.id, 'Always answer in Korean.\n');
  propose();
  const [item] = (await home()).items;
  await act(item!.id, 'use');
  expect(getProjectKnowledge().readInstructions(b.id)).toBe(`Always answer in Korean.\nFrom invoice: ${MEMORY}`);
});

test('Ignore is learned: the same suggestion does not come back even when it is generated again', async () => {
  const b = createProject({ name: 'payroll', primaryFolder: target });
  propose();
  const [item] = (await home()).items;
  expect((await act(item!.id, 'ignore')).status).toBe(200);
  expect((await home()).items).toHaveLength(0);
  propose(); // same card id again
  expect((await home()).items).toHaveLength(0);
  expect(getProjectKnowledge().readInstructions(b.id)).toBe('');
  expect(readNoticedEvents(stateRoot).map((e) => e.kind)).toEqual(['suggested', 'ignored']);
});

test('a target that is not a project cannot be Used (409) and nothing is written or logged as used', async () => {
  propose();
  const [item] = (await home()).items;
  expect(item!.targetProject.id).toBeNull();
  expect((await act(item!.id, 'use')).status).toBe(409);
  expect(readNoticedEvents(stateRoot).map((e) => e.kind)).toEqual(['suggested']);
});

test('bad requests: unknown id 404 · bad action 400', async () => {
  createProject({ name: 'payroll', primaryFolder: target });
  propose();
  const [item] = (await home()).items;
  expect((await act('cp-nope', 'use')).status).toBe(404);
  expect((await act(item!.id, 'delete')).status).toBe(400);
});

test('no suggestion source wired: the panel says so instead of showing «nothing»', async () => {
  const res = await handleDesktopHome(new Request('http://x/v1/desktop/home'), { authorize: () => true, listOpenDecisions: async () => [] });
  expect((await res.json() as { noticed: { source: null } }).noticed.source).toBeNull();
});

test('only the open project gets cards: another project sees none, is not announced, and cannot act on them', async () => {
  const b = createProject({ name: 'payroll', primaryFolder: target });
  const other = createProject({ name: 'website', primaryFolder: join(root, 'website') });
  propose();
  expect((await home(other.id)).items).toHaveLength(0);
  expect(readNoticedEvents(stateRoot)).toHaveLength(0); // nothing was shown, so nothing is logged as suggested
  const shownCards = (await home(b.id)).items;
  expect(shownCards).toHaveLength(1);
  expect((await act(shownCards[0]!.id, 'use', other.id)).status).toBe(409);
  expect(getProjectKnowledge().readInstructions(other.id)).toBe('');
  expect((await act(shownCards[0]!.id, 'use', b.id)).status).toBe(200);
});

test('the card carries no folder path, session id or session-file link; secrets in the memory are masked before they show or are saved', async () => {
  const b = createProject({ name: 'payroll', primaryFolder: target });
  const sessions = join(root, 'sessions2');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'leak.jsonl'), [
    JSON.stringify({ type: 'session_meta', payload: { id: 'leak-session', cwd: join(root, 'billing') } }),
    JSON.stringify({ type: 'response_item', payload: { role: 'assistant', content: 'Decision: payroll CSV export uses Authorization: Bearer abcdef1234567890abcdef token.' } }),
  ].join('\n') + '\n');
  ingestExternalCliSessions(stateRoot, { codexRoots: [sessions], claudeRoots: [] });
  generateCrossProjectProposals({ stateRoot, targetProjectPath: target, contextText: 'payroll CSV export', persist: true });
  const items = (await home(b.id)).items as unknown as Array<Record<string, unknown>>;
  const leak = items.find((item) => JSON.stringify(item).includes('billing'));
  const text = JSON.stringify(items);
  expect(text).not.toContain(root);
  expect(text).not.toContain('leak-session');
  expect(text).not.toContain('session://');
  expect(text).not.toContain('abcdef1234567890abcdef');
  expect(leak).toBeDefined();
  await act(String(leak!.id), 'use', b.id);
  expect(getProjectKnowledge().readInstructions(b.id)).not.toContain('abcdef1234567890abcdef');
});
