import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyToRealPc, loadReversiblePolicy, type ReversibleCard } from './reversible-computer.js';

test('policy: shipped YAML loads, out-of-range numbers are clamped, a bad kind list fails closed', () => {
  const shipped = loadReversiblePolicy();
  expect(shipped.riskyKinds).toEqual(['install', 'config-change', 'unknown-app']);
  expect(shipped.restoreTargetMs).toBe(5000);
  const dir = mkdtempSync(join(tmpdir(), 'rev-policy-'));
  try {
    const p = join(dir, 'p.yaml');
    writeFileSync(p, 'restore_target_ms: 1\nreason_max_chars: 99999\nrisky_kinds: [install]\n');
    expect(loadReversiblePolicy(p)).toMatchObject({ restoreTargetMs: 500, reasonMaxChars: 400, selector: '' });
    writeFileSync(p, 'restore_target_ms: 5000\nreason_max_chars: 100\nrisky_kinds: []\n');
    expect(() => loadReversiblePolicy(p)).toThrow('risky_kinds');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('applyToRealPc: only a finished card with a receipt and an explicit confirmation reaches the real PC', async () => {
  const base = { kind: 'reversible-card', ref: { graph: 'g', run: 'r', node: 'n' }, title: 't', result: 'r', step: 'done', realPc: { touched: false, apply: 'awaiting-user-confirm' } } as const;
  const done: ReversibleCard = { ...base, status: 'done', restore: { ok: true, state: 'suspended', ms: 1, withinTarget: true }, receipt: { what: 'x' } };
  const calls: string[] = [];
  const apply = async (r: { what: string }) => { calls.push(r.what); };
  expect((await applyToRealPc(done, { confirmed: false }, apply)).applied).toBe(false);
  expect((await applyToRealPc({ ...done, status: 'rolled-back' }, { confirmed: true }, apply)).applied).toBe(false);
  expect((await applyToRealPc({ ...done, receipt: undefined }, { confirmed: true }, apply)).applied).toBe(false);
  expect((await applyToRealPc({ ...done, restore: undefined }, { confirmed: true }, apply)).applied).toBe(false);
  expect(calls).toEqual([]);
  expect((await applyToRealPc(done, { confirmed: true }, apply)).applied).toBe(true);
  expect((await applyToRealPc(done, { confirmed: true }, apply)).applied).toBe(false);
  expect((await applyToRealPc({ ...done, restore: { ...done.restore!, withinTarget: false } }, { confirmed: true }, apply)).applied).toBe(false);
  const failed = { ...done };
  const failedCalls: string[] = [];
  const fail = async () => { failedCalls.push('execute'); throw Error('private transport details'); };
  expect((await applyToRealPc(failed, { confirmed: true }, fail)).why).not.toContain('private');
  expect((await applyToRealPc(failed, { confirmed: true }, fail)).applied).toBe(false);
  expect(failedCalls).toEqual(['execute']);
  expect(calls).toEqual(['x']);
});
