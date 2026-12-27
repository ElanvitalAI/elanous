import { expect, test } from 'bun:test';
import { beginInstallChecks, clashCount, closedInWindow, judgeInstallChecks, measureInstallEvidence, readyForWindow, ledgerEnd, settleInstallChecks } from './rail-install-checks.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeRequest, loadRailPolicy, openRequest } from './rail.js';
import type { LedgerRow } from '../../land-graph/land-graph.js';

const before = { install: 'fixture', sha: 'a'.repeat(40), before: 379 };
// 출처: graphs/policies/rail-install.yaml.
const dropPercent = 50;
const noLanding = { after: 1, landed: 0, allLanded: 0, closed: 0, ready: true, refusal: 'gate refused' };
test('a sharp unexplained drop and no landing are both bad', () => {
  expect(judgeInstallChecks(before, noLanding, dropPercent)).toMatchObject({ landing: 'bad', clash: 'bad', landingReason: expect.stringContaining('gate refused') });
  expect(judgeInstallChecks(before, { ...noLanding, closed: 200 }, dropPercent).clash).toBe('good');
});
test('unknown and empty are not successes', () => {
  expect(judgeInstallChecks(before, { ...noLanding, ready: false, after: null }, dropPercent)).toMatchObject({ landing: 'nothing-ready', clash: 'not-measured' });
  expect(judgeInstallChecks(before, { ...noLanding, landed: null, allLanded: null }, dropPercent)).toMatchObject({ landing: 'not-measured', clash: 'not-measured' });
  expect(judgeInstallChecks(before, { ...noLanding, landed: 1, after: 379 }, dropPercent)).toMatchObject({ landing: 'good', clash: 'good' });
  expect(judgeInstallChecks(before, noLanding, dropPercent, true)).toMatchObject({ landing: 'replaced', clash: 'replaced' });
});
test('the readiness window uses decisions rather than queue length', () => {
  const from = Date.parse('2026-12-26T00:00:00Z'), to = Date.parse('2026-12-26T00:30:00Z');
  const row = (at: string, action: 'land' | 'wait', why = ''): LedgerRow => ({ event: 'decision', at, pr: 17, head: 'a', mode: 'live', action, why });
  expect(readyForWindow([row('2026-12-25T23:59:00Z', 'land'), row('2026-12-26T00:20:00Z', 'wait', 'slots 2 full')], from, to)).toBe(true);
  expect(readyForWindow([row('2026-12-25T23:59:00Z', 'wait', 'red'), row('2026-12-26T00:20:00Z', 'wait', 'red')], from, to)).toBe(false);
  expect(readyForWindow([], from, to)).toBeNull();
  expect(readyForWindow([row('2026-12-25T23:59:00Z', 'land'), { ...row('2026-12-26T00:20:00Z', 'wait'), event: 'not-seen' }], from, to)).toBeNull();
});

test('landing receipts use the installed revision and torn evidence is unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'install-check-read-'));
  const start = Date.parse('2026-12-26T00:00:00Z'), end = Date.parse('2026-12-26T00:30:00Z');
  const sha = 'a'.repeat(40), other = 'b'.repeat(40), file = join(root, 'land-graph/train.jsonl');
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const at = new Date(start + 60_000).toISOString();
    const lines = [{ at, event: 'train.run-header', rev: sha },
      { at, event: 'train.landed', rev: other, pr: 1, head: other, mergeSha: other },
      { at, event: 'train.landed', rev: sha, pr: 2, head: sha, mergeSha: sha }];
    writeFileSync(file, lines.map(r => JSON.stringify(r)).join('\n') + '\n');
    expect(measureInstallEvidence(root, sha, start, end, () => 0, () => 2).landed).toBe(1);
    writeFileSync(file, JSON.stringify(lines[1]) + '\n');
    expect(measureInstallEvidence(root, sha, start, end, () => 0, () => 1).landed).toBe(0);
    writeFileSync(file, JSON.stringify({ ...lines[1], rev: undefined }) + '\n');
    expect(measureInstallEvidence(root, sha, start, end, () => 0, () => 1).landed).toBeNull();
    writeFileSync(file, '{');
    expect(measureInstallEvidence(root, sha, start, end, () => 0, () => 2).landed).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a repeated length counts by the time of its list, and an old one is unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'install-check-clash-')), end = Date.parse('2026-12-26T00:30:00Z'), installed = Date.parse('2026-12-26T00:00:00Z');
  const tick = (listAt?: string) => writeFileSync(join(root, 'land-graph/head-moves-tick.json'), JSON.stringify({ at: new Date(end).toISOString(), waiting: 379, ...(listAt ? { listAt } : {}) }));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    expect(clashCount(root, end, installed)).toBeNull();
    tick('2026-12-26T00:12:00Z'); expect(clashCount(root, end, installed)).toBe(379);
    tick('2026-12-25T23:58:00Z'); expect(clashCount(root, end, installed)).toBeNull();
    tick(); expect(clashCount(root, end, installed)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('closed pull requests are asked for by the time of closing', () => {
  const from = Date.parse('2026-12-26T00:00:00Z'), to = Date.parse('2026-12-26T00:30:00Z');
  let asked: readonly string[] = [];
  const answer = (out: string, ok = true, maybeTruncated = false) => ((args: readonly string[]) => { asked = args; return { ok, maybeTruncated, stdout: Buffer.from(out) }; }) as never;
  expect(closedInWindow(from, to, answer('[{"number":1},{"number":2}]'))).toBe(2);
  expect(asked).toContain('is:unmerged closed:2026-12-26T00:00:00Z..2026-12-26T00:30:00Z');
  expect(closedInWindow(from, to, answer('[]', false))).toBeNull();
  expect(closedInWindow(from, to, answer('[]', true, true))).toBeNull();
});

test('only the end of a ledger is read, and an end that does not reach back far enough is unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'install-check-tail-')), file = join(root, 'l.jsonl'), at = (m: number) => new Date(Date.parse('2026-12-26T00:00:00Z') + m * 60_000).toISOString();
  const lines = Array.from({ length: 30 }, (_, m) => JSON.stringify({ at: at(m) }) + '\n'), half = Buffer.byteLength(lines.slice(15).join(''));
  try {
    writeFileSync(file, lines.join(''));
    expect(ledgerEnd(file, Date.parse(at(20)), half)?.at(-1)).toEqual({ at: at(29) });
    expect(ledgerEnd(file, Date.parse(at(5)), half)).toBeNull();
    expect(ledgerEnd(file, Date.parse(at(5)))).toHaveLength(lines.length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('a failed install is recorded once without an incident or reading evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'install-check-failed-'));
  const start = new Date('2026-12-26T00:00:00Z'), due = new Date('2026-12-26T00:30:00Z');
  const notices: string[] = [], policy = loadRailPolicy().policy!;
  const io = { stateRoot: root, policy, host: 'fixture', incident: (i: { detail: string }) => notices.push(i.detail) };
  try {
    const request = { kind: 'rail', door: 'rail run', actor: { actor: 'FLEET-LEAD', basis: 'sim' }, target: before.sha };
    const install = openRequest(io, request, start);
    if (!install.ok) throw Error('request refused');
    expect(beginInstallChecks(root, install.id, before.sha, start)).toBe(true);
    closeRequest(io, { id: install.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 1, target: before.sha }, start);
    const unread: typeof measureInstallEvidence = () => { throw Error('unexpected evidence read'); };
    expect(settleInstallChecks(io, new Date(+due - 1), unread)).toEqual([]);
    expect(settleInstallChecks(io, due, unread)).toMatchObject([{ landing: 'not-measured', clash: 'not-measured', landingReason: 'install failed', clashReason: 'install failed' }]);
    expect(settleInstallChecks(io, due, unread)).toEqual([]);
    expect(notices).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
