import { mergeFixture } from '../land/smart-receipt-common.js';
import { liveFarmIntake } from '../../../kit/office-farm-receipt/index.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { farmFixture, simWorldScenarios } from './office-qa-real-receipt-to-judge.js';
import { winPolicy } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
});

test('reject malformed receipts and park wrong cells without writing a pass', () => {
  const f = farmFixture();
  try {
    expect(() => f.send({ ...f.receipt, covers: [] })).toThrow('Invalid farm receipt');
    expect(() => f.send({ ...f.receipt, fail: 1 })).toThrow('Invalid farm receipt');
    f.metas.set(101, { ...f.metas.get(101)!, body: '칸: FIXTURE-OTHER' });
    expect(f.send().rows[0]!.reason).toBe('cell-unbound');
    expect(f.store.show(101)).toEqual([]);
  } finally { f.close(); }
});

test('failed farm evidence remains failed at the real-machine gate', () => {
  const f = farmFixture();
  try {
    f.send({ ...f.receipt, result: 'fail', pass: 0, fail: 2 });
    expect(f.store.decide({ number: 101, head: f.head, files: f.metas.get(101)!.files! })).toBe('receipt-fail');
  } finally { f.close(); }
});

test('concurrent intake refuses before writing and replay repairs a lost journal update', () => {
  const f = farmFixture();
  try {
    const dir = join(f.root, winPolicy().receipt_dir, 'farm-intake');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, f.receipt.id + '.json.lock'));
    expect(() => f.send()).toThrow();
    expect(f.store.show(101)).toEqual([]);
  } finally { f.close(); }
  const recovered = farmFixture();
  try {
    recovered.store.write({ pr: 101, head: recovered.head, host: recovered.receipt.hostHandle, result: 'pass',
      summary: '2 pass · 0 fail', farmReceipt: recovered.receipt.id, cells: ['FIXTURE-FIRST'] });
    expect(recovered.send().added).toBe(1);
    expect(recovered.store.show(101)).toHaveLength(1);
  } finally { recovered.close(); }
});

test('live judge intake reads its metadata cache and writes a measured patch identity', async () => {
  const f = farmFixture();
  try {
    const git = mergeFixture(f.root);
    const receipt = { ...f.receipt, covers: f.receipt.covers.map(c => ({ ...c, head: git.oldHead })) };
    const home = butlerHome(f.root);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'pr-meta.json'), JSON.stringify(Object.fromEntries([...f.metas].map(([pr, meta]) =>
      [pr, { ...meta, head: git.oldHead }]))));
    expect((await liveFarmIntake(f.root, git.repo, JSON.stringify(receipt))).added).toBe(2);
    expect(f.store.show(101)[0]).toMatchObject({ head: git.oldHead, patchId: git.patch(git.oldHead) });
    expect((await liveFarmIntake(f.root, git.repo, JSON.stringify(receipt))).added).toBe(0);
  } finally { f.close(); }
});

test('several cells on one PR share one row; arm64 never supplies x64 evidence', () => {
  const f = farmFixture();
  try {
    f.metas.set(101, { ...f.metas.get(101)!, body: '칸: FIXTURE-FIRST · FIXTURE-SECOND' });
    const receipt = { ...f.receipt, covers: f.receipt.covers.map(c => ({ ...c, pr: 101 })) };
    expect(f.send(receipt).added).toBe(1);
    expect(f.store.show(101)).toHaveLength(1);
    expect(f.store.show(101)[0]!.cells).toEqual(['FIXTURE-FIRST', 'FIXTURE-SECOND']);
  } finally { f.close(); }
  const arm = farmFixture();
  try {
    arm.metas.set(101, { ...arm.metas.get(101)!, files: ['src/win/installer-x64.ps1'] });
    expect(arm.send({ ...arm.receipt, arch: 'arm64' }).rows[0]!.reason).toBe('arch-mismatch');
    expect(arm.store.show(101)).toHaveLength(0);
  } finally { arm.close(); }
});
