import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { canaryLedger, fenceRailInstall, hostFence, installingHosts, launchIfOpen, queueCanary } from '../../../worker/fleet-canary-ledger.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
function world() {
  const root = mkdtempSync(join(tmpdir(), 'launch-lock-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
  const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, new Date());
  if (!req.ok) throw Error('request');
  closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: 'a'.repeat(40) }, new Date());
  const rows = (table: string) => { const db = canaryLedger(root); try { return db.query(`SELECT * FROM ${table}`).all().length; } finally { db.close(); } };
  return { root, id: req.id, rows };
}

test('a rail marks its hosts at once while a dispatch is on the wire', () => {
  const w = world();
  let ms = 0;
  expect(launchIfOpen(w.root, () => {
    const t = Date.now();
    hostFence(w.root, 'rail-1', 'aws9', true); // «database is locked» after 5 s before
    ms = Date.now() - t;
  })).toBe(true);
  expect(ms).toBeLessThan(2000);
  expect([...installingHosts(w.root)]).toEqual(['aws9']);
  expect(w.rows('launching')).toBe(0);
}, 30000);

test('an install is recorded only after the dispatch before it returned', async () => {
  const w = world(), log = join(w.root, 'order');
  writeFileSync(log, '');
  const script = `const m = await import(${JSON.stringify(resolve(import.meta.dir, '../../../worker/fleet-canary-ledger.ts'))}); const { appendFileSync } = await import('node:fs');
    appendFileSync(${JSON.stringify(log)}, 'asked '); m.queueCanary(${JSON.stringify(w.root)}, ${JSON.stringify(w.id)}, 60); appendFileSync(${JSON.stringify(log)}, 'recorded ');`;
  let child!: ReturnType<typeof Bun.spawn>;
  launchIfOpen(w.root, () => {
    child = Bun.spawn(['bun', '-e', script], { stdout: 'ignore', stderr: 'inherit' });
    const until = Date.now() + 15_000;
    while (!readFileSync(log, 'utf8').includes('asked') && Date.now() < until) Bun.sleepSync(50);
    Bun.sleepSync(1000);
    writeFileSync(log, readFileSync(log, 'utf8') + 'returned ');
  });
  expect(await child.exited).toBe(0);
  expect(readFileSync(log, 'utf8')).toBe('asked returned recorded ');
}, 60000);

test('a failed dispatch frees its row, and a crashed one stops counting', () => {
  const w = world();
  expect(() => launchIfOpen(w.root, () => { throw Error('ssh failed'); })).toThrow('ssh failed');
  expect(w.rows('launching')).toBe(0);
  const db = canaryLedger(w.root);
  db.query('INSERT INTO launching VALUES (?,?)').run('dead', Date.now() - 1); db.close();
  const t = Date.now();
  fenceRailInstall(w.root, 'rail-2', 'b'.repeat(40), 60);
  expect(queueCanary(w.root, w.id, 60)).toBe(true);
  expect(Date.now() - t).toBeLessThan(3000);
}, 30000);
