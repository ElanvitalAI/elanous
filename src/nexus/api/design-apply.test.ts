import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyPatch } from 'diff';

import { createDesignBoard } from '../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../apps/desktop/src/design/design-store.js';
import { contractFromDocument } from '../../kit/goal-contract/index.js';
import { extractVerbatimOriginalAsk, lintGoalFile, parseGoalId, parseGoalType } from '../../self-implement/goal-author.js';
import { goalIntakeRefusal } from '../../self-implement/goal-contract-fields.js';
import { createRepositoryReferencedFileReader } from '../../self-implement/goal-file-reader.js';
import { handleDesignBoards } from './design-boards.js';

const path = '/v1/design/boards/main/apply-to-code';
const before = '.send { background: red; }\n';
const after = '.send { background: blue; }\n';
const input = { action: 'preview', dataEl: 'chat.send', properties: { background: 'blue' } };
let root: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'design-apply-test-'));
  project = join(root, 'project');
  mkdirSync(join(project, 'docs/goals'), { recursive: true });
  writeFileSync(join(project, 'mapped.css'), before);
  writeFileSync(join(project, 'unmapped.css'), before);
  writeFileSync(join(root, 'outside.css'), before);
  symlinkSync(join(root, 'outside.css'), join(project, 'linked.css'));
  const board = createDesignBoard({
    id: 'main', projectId: 'project', title: 'Chat', updatedAt: new Date().toISOString(),
    frames: [{ id: 'chat', title: 'Chat', stepId: null, device: 'web', width: 900, height: 700, layers: [
      { id: 'send', name: 'Send', kind: 'button', dataEl: 'chat.send', tokenRefs: {}, source: { file: 'mapped.css', selector: '.send' } },
      { id: 'other', name: 'Other', kind: 'button', dataEl: 'chat.other', tokenRefs: {} },
      { id: 'linked', name: 'Linked', kind: 'button', dataEl: 'chat.linked', tokenRefs: {}, source: { file: 'linked.css', selector: '.send' } },
    ] }],
  });
  createDesignStore({ projectRoot: project }).saveBoard(board);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function post(body: unknown) {
  return handleDesignBoards(new Request(`http://nexus${path}`, {
    method: 'POST', body: JSON.stringify(body),
  }), path, { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }) });
}

function goals() {
  return readdirSync(project, { recursive: true, encoding: 'utf8' }).filter(file => /(?:^|\/)GOAL-.*\.md$/.test(file));
}

async function preview() {
  const res = await post(input);
  expect(res.status).toBe(200);
  const card = await res.json() as { id: string; file: string; diff: string };
  expect(card.file).toBe('mapped.css');
  expect(applyPatch(before, card.diff)).toBe(after);
  expect(goals()).toEqual([]);
  return card;
}

test('rereads an anchored radius through the real board API without writing', async () => {
  const css = '.send { border-radius: 24px; }\n';
  writeFileSync(join(project, 'mapped.css'), css);
  const response = await post({ action: 'reread', dataEl: 'chat.send' });
  expect(response.status).toBe(200);
  const body = await response.json() as { board: { frames: Array<{ layers: Array<{ style: { radius: number } }> }> } };
  expect(body.board.frames[0]!.layers[0]!.style.radius).toBe(24);
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toBe(css);
  expect((await post({ action: 'reread', dataEl: 'chat.other' })).status).toBe(422);
  expect((await post({ action: 'reread', dataEl: 'chat.linked' })).status).toBe(422);
  writeFileSync(join(project, 'mapped.css'), '.send { border-radius: var(--radius); }\n');
  expect((await post({ action: 'reread', dataEl: 'chat.send' })).status).toBe(422);
});

test('a reviewed CSS patch can be applied once and stale cards never write', async () => {
  const card = await preview();
  const response = await post({ action: 'apply', id: card.id });
  expect(await response.json()).toEqual({ ok: true, status: 'applied' });
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toBe(after);
  expect((await post({ action: 'apply', id: card.id })).status).toBe(409);
  writeFileSync(join(project, 'mapped.css'), before);
  const stale = await preview();
  const external = '.send { background: green; }\n';
  writeFileSync(join(project, 'mapped.css'), external);
  expect((await post({ action: 'apply', id: stale.id })).status).toBe(409);
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toBe(external);
});

test('concurrent approvals publish one harness-loadable goal for the exact reviewed patch', async () => {
  const card = await preview();
  const decision = { action: 'approve', id: card.id };
  const results = await Promise.all([post(decision), post(decision)]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const approved = results.find(r => r.status === 201)!;
  const { goalFile } = await approved.json() as { goalFile: string };
  expect(goals()).toEqual([goalFile]);
  const read = createRepositoryReferencedFileReader(project)(goalFile);
  expect(read.kind).toBe('ok');
  if (read.kind !== 'ok') throw new Error(read.kind);
  expect(goalIntakeRefusal(read.contents)).toBeNull();
  expect(parseGoalId(read.contents)).toMatch(/^[a-f0-9]{16}$/);
  expect(parseGoalType(read.contents)).toBe('implement');
  expect(extractVerbatimOriginalAsk(read.contents)?.ask.split('\n')[0]).toBe('대상 경로: mapped.css');
  const contract = contractFromDocument(read.contents);
  expect('value' in contract && !contract.incomplete).toBe(true);
  expect(lintGoalFile(read.contents, 'design-apply', {
    readReferencedFile: createRepositoryReferencedFileReader(project),
  }).filter(finding => finding.level === 'ERROR')).toEqual([]);
  expect(read.contents).toContain(card.diff);
  expect(read.contents).toContain('Only "mapped.css" may change.');
  expect(readdirSync(join(project, dirname(goalFile)))).toHaveLength(1);
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toBe(before);
  expect((await post(decision)).status).toBe(409);
  expect(goals()).toEqual([goalFile]);
}, 30_000);

test('rollback restores only the reviewed applied stylesheet and never creates another goal', async () => {
  const { id } = await preview();
  expect((await post({ action: 'approve', id })).status).toBe(201);
  expect((await (await post({ action: 'status', id })).json()).applied).toBe(false);
  expect((await post({ action: 'rollback', id })).status).toBe(409);
  writeFileSync(join(project, 'mapped.css'), after);
  expect((await (await post({ action: 'status', id })).json()).applied).toBe(true);
  writeFileSync(join(project, 'mapped.css'), '.send { background: green; }\n');
  expect((await post({ action: 'rollback', id })).status).toBe(409);
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toContain('green');
  writeFileSync(join(project, 'mapped.css'), after);
  expect((await post({ action: 'rollback', id })).status).toBe(200);
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toBe(before);
  expect(goals()).toHaveLength(1);
  expect((await post({ action: 'rollback', id })).status).toBe(409);
});

test('a lost approval response can be recovered without merging separate approvals', async () => {
  const first = await preview();
  const response = await post({ action: 'approve', id: first.id });
  expect(response.status).toBe(201); // Simulate losing this response, not the published goal.
  expect((await post({ action: 'approve', id: first.id })).status).toBe(409);
  const recovered = await post({ action: 'status', id: first.id });
  const receipt = await recovered.json() as { ok: boolean; status: string; goalFile: string };
  expect(receipt.ok).toBe(true);
  expect(receipt.status).toBe('approved');
  expect(goals()).toEqual([receipt.goalFile]);
  const otherPath = '/v1/design/boards/other/apply-to-code';
  const other = await handleDesignBoards(new Request(`http://nexus${otherPath}`, {
    method: 'POST', body: JSON.stringify({ action: 'status', id: first.id }),
  }), otherPath, { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }) });
  expect(other.status).toBe(409);
  const second = await post(input);
  const secondCard = await second.json() as { id: string };
  expect(secondCard.id).not.toBe(first.id);
  expect((await post({ action: 'approve', id: secondCard.id })).status).toBe(201);
  expect(goals()).toHaveLength(2);
});

test('approved patch cannot close its Markdown fence through CSS context', async () => {
  writeFileSync(join(project, 'mapped.css'), '/*\n~~~\n~~~~~\n*/\n.send { background: red; }\n');
  const response = await post(input);
  expect(response.status).toBe(200);
  const card = await response.json() as { id: string; diff: string };
  expect(card.diff).toContain(' ~~~~~');
  const approved = await post({ action: 'approve', id: card.id });
  expect(approved.status).toBe(201);
  const { goalFile } = await approved.json() as { goalFile: string };
  const goal = readFileSync(join(project, goalFile), 'utf8');
  expect(goal).toContain(`## Approved patch\n~~~~~~diff\n${card.diff}\n~~~~~~\n`);
});

test('reject closes confirmation with zero goals and later approval fails', async () => {
  const { id } = await preview();
  expect(await (await post({ action: 'reject', id })).json()).toEqual({ ok: true, status: 'rejected' });
  expect((await post({ action: 'approve', id })).status).toBe(409);
  expect(goals()).toEqual([]);
  expect(readFileSync(join(project, 'mapped.css'), 'utf8')).toBe(before);
});

test('unmapped files, forged maps and mapped symlink escapes produce no confirmation or goal', async () => {
  expect((await post({ ...input, file: 'unmapped.css' })).status).toBe(400);
  expect((await post({ ...input, board: { source: { file: 'unmapped.css', selector: '.send' } } })).status).toBe(400);
  expect((await post({ ...input, dataEl: 'chat.other' })).status).toBe(422);
  expect((await post({ ...input, dataEl: 'chat.linked' })).status).toBe(422);
  const { id } = await preview();
  expect((await post({ action: 'approve', id, file: 'unmapped.css' })).status).toBe(400);
  expect((await post({ action: 'reject', id })).status).toBe(200);
  expect(goals()).toEqual([]);
  expect(readFileSync(join(project, 'unmapped.css'), 'utf8')).toBe(before);
  expect(readFileSync(join(root, 'outside.css'), 'utf8')).toBe(before);
});

test('approval refuses a changed source snapshot', async () => {
  const { id } = await preview();
  writeFileSync(join(project, 'mapped.css'), '.send { background: green; }\n');
  expect((await post({ action: 'approve', id })).status).toBe(409);
  expect(goals()).toEqual([]);
});

test('approval can retry after an unsafe goal directory is repaired', async () => {
  const { id } = await preview();
  const goalDir = join(project, 'docs/goals');
  const outside = join(root, 'outside-goals');
  mkdirSync(outside);
  rmSync(goalDir, { recursive: true });
  symlinkSync(outside, goalDir);
  expect((await post({ action: 'approve', id })).status).toBe(500);
  expect(readdirSync(outside)).toEqual([]);
  expect(goals()).toEqual([]);
  rmSync(goalDir);
  mkdirSync(goalDir);
  expect((await post({ action: 'approve', id })).status).toBe(201);
  expect(goals()).toHaveLength(1);
});
