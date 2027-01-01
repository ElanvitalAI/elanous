import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mayUseStudio } from './studio-access.js';
import { createCompanyWorkspaceStore, parseCompanyWorkspace, type CompanyWorkspace } from './company-workspace.js';

const company = { mode: 'company' as const };
const ask = (store: ReturnType<typeof createCompanyWorkspaceStore>, memberId: string, studioId: string) =>
  mayUseStudio(company, { memberId, workspaceStore: store, plan: { currentTier: () => { throw new Error('a company question must not read a plan'); } } }, studioId);

test('a company workspace keeps members, roles, a vault, a spending limit and a record, and the same one answers every studio', async () => {
  const path = join(tmpdir(), `company-workspace-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  const clock = { at: Date.parse('2026-12-24T00:00:00.000Z') };
  const store = createCompanyWorkspaceStore({ path, now: () => new Date(clock.at) });
  expect(store.read()).toEqual({ ok: true, workspace: null });
  expect(ask(store, 'ada', 'atelier')).toEqual({ allowed: false, reason: 'There is no company workspace.' });
  const opened = await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 1 });
  expect(opened.ok).toBe(true);
  if (!opened.ok || !opened.workspace) throw new Error('open failed');
  expect(opened.workspace.members).toEqual([{ id: 'ada', role: 'owner' }]);
  expect(opened.workspace.vault).toEqual({ id: 'acme-vault' });
  expect(opened.workspace.spendingLimit).toBe(1);
  expect(opened.workspace.record.map(entry => entry.what)).toEqual(['opened']);
  clock.at += 1000;
  const added = await store.addMember('ada', { id: 'bea', role: 'viewer' });
  expect(added.ok && added.workspace && added.workspace.members.map(member => member.role)).toEqual(['owner', 'viewer']);
  for (const studioId of ['atelier', 'finance']) {
    expect(ask(store, 'ada', studioId).sees).toEqual(['vault', 'spend', 'record', 'members']);
    expect(ask(store, 'bea', studioId).sees).toEqual(['vault']);
  }
  const again = await store.open({ id: 'acme', name: 'Other', ownerId: 'cy', spendingLimit: 9 });
  expect(again.ok && again.workspace && again.workspace.vault.id).toBe('acme-vault');
  expect(again.ok && again.workspace && again.workspace.record.length).toBe(2);
});

test('a member sees only what the role allows, and a removed member is refused at the next question', async () => {
  const path = join(tmpdir(), `company-workspace-role-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  const store = createCompanyWorkspaceStore({ path, now: () => new Date('2026-12-24T00:00:00.000Z') });
  await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 1 });
  await store.addMember('ada', { id: 'bea', role: 'member' });
  await store.addMember('ada', { id: 'cy', role: 'viewer' });
  expect(ask(store, 'bea', 'atelier').sees).toEqual(['vault', 'spend']);
  expect(await store.spend('bea', 'atelier')).toEqual({ allowed: true, reason: 'Within the spending limit.' });
  expect(await store.spend('bea', 'finance')).toEqual({ allowed: false, reason: 'The spending limit is reached.' });
  expect(await store.spend('cy', 'atelier')).toEqual({ allowed: false, reason: 'Your role cannot spend.' });
  expect(ask(store, 'cy', 'finance').sees).toEqual(['vault']);
  const before = ask(store, 'bea', 'atelier');
  expect(before.allowed).toBe(true);
  const removed = await store.removeMember('ada', 'bea');
  expect(removed.ok && removed.workspace && removed.workspace.record.some(entry => entry.what === 'removed bea')).toBe(true);
  expect(ask(store, 'bea', 'atelier')).toEqual({ allowed: false, reason: 'You are not in this company workspace.' });
  expect(ask(store, 'bea', 'finance')).toEqual({ allowed: false, reason: 'You are not in this company workspace.' });
});

test('a file that cannot be read, a broken line, an old shape and two spends at once do not become a pass', async () => {
  const dir = join(tmpdir(), `company-workspace-edges-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(dir, { mode: 0o700 });
  const broken = createCompanyWorkspaceStore({ path: join(dir, 'broken.json') });
  writeFileSync(broken.path, '{', { mode: 0o600 });
  expect(broken.read()).toEqual({ ok: false, reason: 'could not read' });
  expect(mayUseStudio(company, { memberId: 'ada', workspaceStore: broken }, 'atelier')).toEqual({ allowed: false, reason: 'The company workspace could not be read.' });
  const old = createCompanyWorkspaceStore({ path: join(dir, 'old.json') });
  writeFileSync(old.path, `${JSON.stringify({ schema: 'company-workspace@0', id: 'acme' })}\n`, { mode: 0o600 });
  expect(parseCompanyWorkspace({ schema: 'company-workspace@0', id: 'acme' })).toBe(null);
  expect(old.read()).toEqual({ ok: false, reason: 'could not read' });
  const blocked = join(dir, 'blocked');
  mkdirSync(blocked, { mode: 0o700 });
  chmodSync(blocked, 0o000);
  const unread = createCompanyWorkspaceStore({ path: join(blocked, 'company-workspace.json') });
  expect(unread.read()).toEqual({ ok: false, reason: 'could not read' });
  chmodSync(blocked, 0o700);

  const path = join(dir, 'race.json');
  const store = createCompanyWorkspaceStore({ path, now: () => new Date('2026-12-24T00:00:00.000Z') });
  await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 1 });
  await store.addMember('ada', { id: 'bea', role: 'member' });
  await store.addMember('ada', { id: 'cy', role: 'member' });
  const [one, two] = await Promise.all([store.spend('bea', 'atelier'), store.spend('cy', 'finance')]);
  const allowed = [one, two].filter(answer => answer.allowed);
  expect(allowed.length).toBe(1);
  const saved = store.read();
  expect(saved.ok && saved.workspace && saved.workspace.record.filter(entry => entry.what.startsWith('spent ')).length).toBe(1);
  expect(await store.spend('bea', '')).toEqual({ allowed: false, reason: 'This studio is not known.' });
  expect(await store.removeMember('bea', 'cy')).toEqual({ ok: false, reason: 'could not read' });
  const still = store.read();
  expect(still.ok && still.workspace && still.workspace.members.map(member => member.id).sort()).toEqual(['ada', 'bea', 'cy']);
});

test('an empty name, a zero limit and a second open after a cut keep one record', async () => {
  const path = join(tmpdir(), `company-workspace-edges2-${Date.now()}.json`);
  const store = createCompanyWorkspaceStore({ path, now: () => new Date('2026-12-24T00:00:00.000Z') });
  expect((await store.open({ id: 'acme', name: '  ', ownerId: 'ada', spendingLimit: 0 })).ok).toBe(false);
  const opened = await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 0 });
  expect(opened.ok && opened.workspace && opened.workspace.spendingLimit).toBe(0);
  expect(await store.spend('ada', 'atelier')).toEqual({ allowed: false, reason: 'The spending limit is reached.' });
  const first = store.read();
  const second = await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 0 });
  expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  const foreign: CompanyWorkspace = {
    schema: 'company-workspace@1', id: 'other', name: 'Other', members: [{ id: 'ada', role: 'owner' }],
    vault: { id: 'other-vault' }, spendingLimit: 0, record: [{ at: '2020-01-01T00:00:00.000Z', who: 'ada', what: 'opened' }],
  };
  expect(parseCompanyWorkspace(foreign)?.id).toBe('other');
  expect(parseCompanyWorkspace({ ...foreign, extra: true })).toBe(null);
});

test('a rejected update at the record cap leaves the previous workspace readable', async () => {
  const path = join(tmpdir(), `company-workspace-cap-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  const store = createCompanyWorkspaceStore({ path, now: () => new Date('2026-12-24T00:00:00.000Z') });
  await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 1 });
  const file = JSON.parse(readFileSync(path, 'utf8')) as CompanyWorkspace;
  writeFileSync(path, JSON.stringify({ ...file, record: Array.from({ length: 1000 }, () => file.record[0]) }));
  const before = readFileSync(path, 'utf8');
  expect(await store.addMember('ada', { id: 'bea', role: 'member' })).toEqual({ ok: false, reason: 'could not read' });
  expect(readFileSync(path, 'utf8')).toBe(before);
  expect(ask(store, 'ada', 'atelier').allowed).toBe(true);
  expect(ask(store, 'bea', 'atelier').allowed).toBe(false);
});
