import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setItems, setItemIfSnapshot } from './checklist.js';
import type { GoalContract } from '../kit/goal-contract/index.js';

const root = mkdtempSync(join(tmpdir(), 'judge-only-'));
setElanousConfigDir(root);
afterEach(() => { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); });
const proof = { kind: 'sim', ref: 'supervisors/PRINCIPLES-DOOR', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'guard', security4: 'none', proof }], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'retry', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'write', proof }] };

test('contract green and done require the snapshot signature, including bulk and simultaneous contract writes', () => {
  addItem('9.9.9', { id: 'GUARD', title: 'Guard', contract });
  addItem('9.9.9', { id: 'LEGACY', title: 'Legacy' });
  setItem('9.9.9', 'GUARD', { evidence: 'owner evidence' }, 'owner');
  for (const actor of ['OP', 'REVIEW-1', 'harness', 'JUDGE-BUTLER']) for (const status of ['green', 'done'] as const)
    expect(() => setItems('9.9.9', ['GUARD'], { status }, actor)).toThrow('judge-butler signature');
  expect(() => setItem('9.9.9', 'LEGACY', { contract, status: 'done' }, 'OP')).toThrow('judge-butler signature');
  expect(() => setItems('9.9.9', ['LEGACY', 'GUARD'], { status: 'green' }, 'OP')).toThrow('judge-butler signature');
  const read = () => listChecklist('9.9.9').items.find(i => i.id === 'GUARD')!;
  expect(read().status).toBe('yellow');
  expect(read().evidence).toBe('owner evidence');
  const item = read();
  const snapshot = { title: item.title, status: item.status, evidence: item.evidence, contract: item.contract, doneProof: item.doneProof, doneCriterion: item.doneCriterion };
  expect(() => setItemIfSnapshot('9.9.9', 'GUARD', { status: 'green' }, 'OP', snapshot)).toThrow('judge-butler signature');
  expect(() => setItemIfSnapshot('9.9.9', 'GUARD', { status: 'green' }, 'JUDGE-BUTLER', { title: item.title, status: item.status, evidence: item.evidence })).toThrow('judge-butler signature');
  expect(() => setItemIfSnapshot('9.9.9', 'GUARD', { status: 'done' }, 'JUDGE-BUTLER', snapshot)).toThrow('judge-butler signature');
  expect(() => setItemIfSnapshot('9.9.9', 'GUARD', { status: 'green', contract }, 'JUDGE-BUTLER', snapshot)).toThrow('judge-butler signature');
  setItemIfSnapshot('9.9.9', 'GUARD', { status: 'green', evidence: 'signed' }, 'JUDGE-BUTLER', snapshot);
  expect(read().status).toBe('green');
  setItem('9.9.9', 'GUARD', { status: 'yellow' }, 'OP');
  expect(read().status).toBe('yellow');
  setItem('9.9.9', 'LEGACY', { status: 'done' }, 'OP');
  expect(() => setItem('9.9.9', 'LEGACY', { contract }, 'OP')).toThrow('judge-butler signature');
  expect(listChecklist('9.9.9').items.find(i => i.id === 'LEGACY')?.status).toBe('done');
}, 30000);
