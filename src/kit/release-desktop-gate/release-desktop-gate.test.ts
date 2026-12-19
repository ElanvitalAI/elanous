import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopVerifyGate, verifyFailureCauses, verifyPassedForDesktop, writeDesktopGate } from './index.js';

const policy = { accept: ['soft-fail', 'mark'] as const, desktop_hard_causes: ['cli-version'] };

test('verify gate: clean · soft-fail · mark pass; hard cause, resume, unknown author and unfinished verify block', () => {
  expect(desktopVerifyGate({ status: 'done', exit: 0, by: 'graph' }, null, policy).basis).toBe('ok');
  expect(desktopVerifyGate({ status: 'done', exit: 1, by: 'graph(soft-fail)' }, { causes: ['nexus-stop'] }, policy).basis).toBe('soft-fail');
  expect(desktopVerifyGate({ status: 'done', exit: 1, by: 'OP', ref: 'msg#1' }, null, policy).basis).toBe('mark');
  expect(desktopVerifyGate({ status: 'done', exit: 1, by: 'OP', ref: 'msg#1' }, { causes: ['cli-version'] }, policy).pass).toBe(false);
  expect(desktopVerifyGate({ status: 'done', exit: 1, by: 'OP(resume)', ref: 'resume verify' }, null, policy).pass).toBe(false);
  expect(desktopVerifyGate({ status: 'done', exit: 1, by: 'graph' }, null, policy).pass).toBe(false);
  expect(desktopVerifyGate({ status: 'skipped' }, null, policy).pass).toBe(false);
  expect(desktopVerifyGate({ status: 'done', exit: 1, by: 'graph(soft-fail)' }, null, { ...policy, accept: [] }).pass).toBe(false);
});

test('verify causes and the daily read of the recorded verdict', () => {
  expect(verifyFailureCauses({ ok: false, expectedVersion: '1.0.0', installedVersion: '0.9.0', steps: { install: 0, selfUpdate: 0 } })).toEqual(['cli-version']);
  expect(verifyFailureCauses({ ok: false, expectedVersion: '1.0.0', installedVersion: null, steps: { install: 1, selfUpdate: 0 } })).toEqual(['cli-install']);
  expect(verifyFailureCauses({ ok: false })).toEqual(['verify-error']);
  const logs = mkdtempSync(join(tmpdir(), 'desktop-gate-'));
  writeFileSync(join(logs, 'verify.rc'), '1');
  expect(verifyPassedForDesktop(logs, '1.0.0')).toBe(false);
  writeDesktopGate(logs, '1.0.0', { pass: true, basis: 'soft-fail', reason: 'waived' });
  expect(verifyPassedForDesktop(logs, '1.0.0')).toBe(true);
  expect(verifyPassedForDesktop(logs, '1.0.1')).toBe(false);
});
