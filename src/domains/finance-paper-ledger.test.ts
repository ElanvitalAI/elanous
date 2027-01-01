import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordPaperRule, reopenPaperRules, getPaperRuleState } from './finance-paper-ledger.js';

const rule = { symbol: 'ABC', side: 'buy', when: 'at-or-below', price: 100, quantity: 2 };
const event = { id: 'event', symbol: 'ABC', price: 90 };

test('paper decisions survive retries, concurrent processes and a rolled-back interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'paper-ledger-'));
  try {
    const script = join(root, 'worker.ts');
    writeFileSync(script, `import { recordPaperRule } from ${JSON.stringify(import.meta.dir + '/finance-paper-ledger.ts')};\nconsole.log(JSON.stringify(recordPaperRule(process.argv[2], ${JSON.stringify(rule)}, ${JSON.stringify(event)}, { dailyOrderLimit: 10 })));`);
    const workers = Array.from({ length: 2 }, () => Bun.spawn([process.execPath, script, root], { stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(workers.map(async p => ({ code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() })));
    expect(results.map(r => [r.code, r.err])).toEqual([[0, ''], [0, '']]);
    expect(results.map(r => JSON.parse(r.out).replayed).sort()).toEqual([false, true]);
    expect(recordPaperRule(root, rule, event).replayed).toBe(true);
    expect(() => recordPaperRule(root, rule, { ...event, price: 80 })).toThrow('Event identity already used');
    const db = new Database(join(root, 'finance/paper-rules.sqlite'));
    expect(db.query('SELECT count(*) AS n FROM decisions').get()).toEqual({ n: 1 });
    db.run('BEGIN IMMEDIATE');
    db.run("INSERT INTO decisions VALUES ('interrupted', 'incomplete', '{}')");
    db.close(); // uncommitted work is rolled back, as after a process cut
    expect(recordPaperRule(root, rule, { ...event, id: 'interrupted' }).replayed).toBe(false);
    const reopened = new Database(join(root, 'finance/paper-rules.sqlite'));
    expect(reopened.query('SELECT count(*) AS n FROM decisions').get()).toEqual({ n: 2 });
    reopened.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unreadable database does not become a successful decision', () => {
  const root = mkdtempSync(join(tmpdir(), 'paper-bad-'));
  try {
    writeFileSync(join(root, 'finance'), 'not a directory');
    expect(() => recordPaperRule(root, rule, event)).toThrow();
    expect(() => reopenPaperRules(root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing call limits fail closed and saved workspace limits apply to later calls', () => {
  const root = mkdtempSync(join(tmpdir(), 'paper-saved-limits-'));
  try {
    expect(() => recordPaperRule(root, rule, { ...event, id: 'missing-limits' })).toThrow('Paper rule limits are missing');
    const first = recordPaperRule(root, rule, { ...event, id: 'saved-first' }, { dailyOrderLimit: 1 });
    expect(first.matched).toBe(true);
    expect(() => recordPaperRule(root, rule, { ...event, id: 'saved-second' })).toThrow('Paper rules are stopped (daily_limit)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('daily limit durably stops rules across days until explicitly reopened', () => {
  const root = mkdtempSync(join(tmpdir(), 'paper-daily-'));
  try {
    const limits = { dailyOrderLimit: 2 };
    expect(recordPaperRule(root, rule, { ...event, id: 'd1', day: '2026-12-25' }, limits).matched).toBe(true);
    expect(getPaperRuleState(root).stopped).toBe(false);
    expect(recordPaperRule(root, rule, { ...event, id: 'd2', day: '2026-12-25' }, limits).matched).toBe(true);
    expect(getPaperRuleState(root)).toMatchObject({ stopped: true, stopReason: 'daily_limit' });
    // Remains stopped on the same day AND on a subsequent day until reopened.
    expect(() => recordPaperRule(root, rule, { ...event, id: 'd3', day: '2026-12-25' }, limits)).toThrow('Paper rules are stopped (daily_limit)');
    expect(() => recordPaperRule(root, rule, { ...event, id: 'd4', day: '2026-12-26' }, limits)).toThrow('Paper rules are stopped (daily_limit)');
    // Already-recorded event still replays idempotently without creating a new order.
    expect(recordPaperRule(root, rule, { ...event, id: 'd1', day: '2026-12-25' }, limits).replayed).toBe(true);
    // Explicit reopen resumes execution.
    expect(reopenPaperRules(root)).toMatchObject({ reopened: true, stopped: false });
    expect(recordPaperRule(root, rule, { ...event, id: 'd5', day: '2026-12-26' }, limits).matched).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('loss limit durably stops rules until explicitly reopened and rejects invalid limit inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'paper-loss-'));
  try {
    const limits = { lossLimit: 100 };
    expect(recordPaperRule(root, rule, { ...event, id: 'l1', loss: 60 }, limits).matched).toBe(true);
    expect(getPaperRuleState(root).stopped).toBe(false);
    expect(recordPaperRule(root, rule, { ...event, id: 'l2', loss: 40 }, limits).matched).toBe(true);
    expect(getPaperRuleState(root)).toMatchObject({ stopped: true, stopReason: 'loss_limit' });
    expect(() => recordPaperRule(root, rule, { ...event, id: 'l3', loss: 0 }, limits)).toThrow('Paper rules are stopped (loss_limit)');
    expect(reopenPaperRules(root)).toMatchObject({ reopened: true, stopped: false });
    expect(recordPaperRule(root, rule, { ...event, id: 'l4', loss: 10 }, limits).matched).toBe(true);
    // Edge: zero daily limit refuses immediately; invalid loss/limit throws instead of becoming 0.
    expect(() => recordPaperRule(root, rule, { ...event, id: 'l-bad-loss', loss: 'unknown' }, limits)).toThrow('Invalid event loss');
    expect(() => recordPaperRule(root, rule, { ...event, id: 'l-bad-limit' }, { dailyOrderLimit: -1 })).toThrow('Invalid daily limit');
    expect(() => recordPaperRule(root, rule, { ...event, id: 'l-zero-cap' }, { dailyOrderLimit: 0 })).toThrow('Paper rules are stopped (daily_limit)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
