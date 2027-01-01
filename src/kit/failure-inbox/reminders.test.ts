import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMsgStore } from '../../msg/msg-store.js';
import { failures, promoteRepeatFailures, submitFailure, sweepFailures } from './index.js';
import { isWait, opensNoRepair } from './detail.js';
import { isReminder, reminderOwner, reminders } from './reminders.js';

test('a reminder keeps its record and its owner, asks no brain, opens no repair, and its owner hears of it once a day', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reminders-'));
  try {
    const now = Date.parse('2026-12-31T01:00:00Z'), hour = 3_600_000, cells: string[] = []; let brains = 0;
    const helpers = { brain: async () => { brains++; return 'P0 medium STRUCTURAL'; }, register: (_: string, cell: { id: string }) => { cells.push(cell.id); } };
    const say = (line: string, ref: string, at: number) => submitFailure(line, { kind: 'loop', ref, by: 'COS', evidence: `${line}: 90 min late` }, root, at);
    for (let n = 4; n > 0; n--) await say('TRAIN-MANAGER does not close «pr-held» in time', 'owner-sla:TRAIN-MANAGER:pr-held', now - n * hour);
    await say('Fleet canary below target', 'fleet-canary', now - 2 * hour);
    await say('ORG-SENSOR does not handle ownerless «readback» intake in time', 'owner-sla:ORG-SENSOR:readback', now - 40 * hour);
    expect(promoteRepeatFailures(root, now, helpers.register)).toEqual([]);
    await sweepFailures(root, now, helpers); await sweepFailures(root, now + hour, helpers);
    expect([brains, cells, failures(root).map(r => [r.closed, r.goalId, r.structCell])]).toEqual([0, [], Array(3).fill([undefined, undefined, undefined])]);
    expect(reminders(failures(root)).map(r => [r.owner, r.count])).toEqual([['TRAIN-MANAGER', 4], ['RUN-DOCTOR', 1], ['ORG-SENSOR', 1]]);
    const mail = (to: string) => { const s = openMsgStore(join(root, 'msg', 'messages.db')); try { return s.listByRecipient(to, 0, 100, { includeAcked: true }); } finally { s.close(); } };
    expect(mail('TRAIN-MANAGER').map(m => m.body)).toEqual(['Reminders of the last day, 1: TRAIN-MANAGER does not close «pr-held» in time (4 times). The list: eln fail reminders']);
    expect([mail('RUN-DOCTOR').length, mail('ORG-SENSOR').length]).toEqual([1, 0]);   // the third was last seen before the day began
    await say('TRAIN-MANAGER does not close «pr-held» in time', 'owner-sla:TRAIN-MANAGER:pr-held', now + 23 * hour);
    await sweepFailures(root, now + 24 * hour, helpers);
    expect(mail('TRAIN-MANAGER')).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('only the known sentences of a loop are reminders', () => {
  expect(isReminder({ kind: 'loop', line: 'Landing rate below target' })).toBe(true);
  expect(isReminder({ kind: 'test', line: 'Landing rate below target' })).toBe(false);
  expect(isReminder({ kind: 'loop', line: 'the build did not finish in time' })).toBe(false);
  expect(reminderOwner({ line: 'Landing rate below target', ref: 'main' })).toBe('TRAIN-MANAGER');
  expect(reminderOwner({ line: 'a new one below target', ref: 'x' })).toBe('RUN-DOCTOR');
});

test('a held gate verdict is a wait whatever its code; other lines about gates are not', () => {
  expect(['Gate verdicts held: avoided', 'Gate verdicts held: two-doors', 'held', 'The gate held nothing', 'Gate verdicts lost: avoided'].map(line => isWait({ line }))).toEqual([true, true, true, false, false]);
});

test('a wait and a test of a part that leaves open no repair; a real failure beside them does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'waits-'));
  try {
    const now = Date.parse('2026-12-31T01:00:00Z'), cells: string[] = [];
    const helpers = { brain: async () => 'P1 medium STRUCTURAL', register: (_: string, cell: { id: string }) => { cells.push(cell.id); } };
    const say = (line: string, kind: 'loop' | 'test', ref: string) => submitFailure(line, { kind, ref, by: 'GATE-DESK', evidence: 'the log line of the failure' }, root, now);
    await say('Gate verdicts held: room-0, spot-1 busy (2 slots)', 'loop', 'gate-verdict:room-0');
    await say('scripts/release-loop/vault-note-node.test.ts > writes the note', 'test', 'scripts/release-loop/vault-note-node.test.ts');
    await say('Trigger cron-hq-survival-backup fails every run: timed out after 600s', 'loop', 'trigger:cron-hq-survival-backup');
    await sweepFailures(root, now + 60_000, helpers);
    const rows = failures(root), of = (word: string) => rows.find(r => r.line.includes(word))!;
    expect([of('Gate verdicts').cell, of('Gate verdicts').goalId, of('Gate verdicts').decision?.startsWith('It only says that something waits')]).toEqual([undefined, undefined, true]);
    expect([of('vault-note').cell, of('vault-note').goalId, of('vault-note').decision?.includes('older release graph')]).toEqual([undefined, undefined, true]);
    expect([!!of('survival-backup').goalId, cells.length]).toEqual([true, 1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a pull request that is red on a leaving test gets its repair, and so does the test itself after its day', async () => {
  const ref = 'scripts/release-loop/resume.test.ts', day = 86_400_000, ends = Date.parse('2027-01-08T00:00:00+09:00');
  const opened = async (kind: 'pr' | 'test', line: string, where: string, at: number) => {
    const root = mkdtempSync(join(tmpdir(), 'leaving-'));
    try {
      await submitFailure(line, { kind, ref: where, by: 'GATE-DESK', evidence: `${ref} > goes on after a stop: expected 2, got 1` }, root, at);
      await sweepFailures(root, at + 60_000, { brain: async () => 'P1 medium STRUCTURAL', register: () => {} });
      const row = failures(root)[0]!; return !!(row.cell ?? row.goalId);
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const now = Date.parse('2026-12-31T01:00:00Z'), red = `${ref} > goes on after a stop`;
  expect([await opened('pr', `#65870 is red: ${red}`, '#65870', now), await opened('test', red, ref, ends - day), await opened('test', red, ref, ends + day)]).toEqual([true, false, true]);
}, 30_000);

test('the list of leaving tests ends on its day and takes no neighbour', () => {
  const at = Date.parse('2026-12-31T01:00:00Z'), line = 'x > y';
  expect(opensNoRepair({ line, ref: './scripts/release-loop/resume.test.ts' }, at)).toContain('older release graph');
  for (const ref of ['scripts/release-loop/version-node.test.ts', 'src/release-loop/resume.test.ts', 'other/scripts/release-loop/resume.test.ts']) expect(opensNoRepair({ line, ref }, at)).toBeNull();
  expect(opensNoRepair({ line, ref: 'scripts/release-loop/resume.test.ts' }, Date.parse('2027-01-09T00:00:00Z'))).toBeNull();
});
