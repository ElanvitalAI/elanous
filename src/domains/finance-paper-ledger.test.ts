import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordPaperRule } from './finance-paper-ledger.js';

const rule = { symbol: 'ABC', side: 'buy', when: 'at-or-below', price: 100, quantity: 2 };
const event = { id: 'event', symbol: 'ABC', price: 90 };

test('paper decisions survive retries, concurrent processes and a rolled-back interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'paper-ledger-'));
  try {
    const script = join(root, 'worker.ts');
    writeFileSync(script, `import { recordPaperRule } from ${JSON.stringify(import.meta.dir + '/finance-paper-ledger.ts')};\nconsole.log(JSON.stringify(recordPaperRule(process.argv[2], ${JSON.stringify(rule)}, ${JSON.stringify(event)})));`);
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
  } finally { rmSync(root, { recursive: true, force: true }); }
});
