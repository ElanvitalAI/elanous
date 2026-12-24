import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openMsgStore, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { recordFileWatcherMemory } from './file-watcher-alert.js';

const reading = { gb: 9, uptime: 'up 4 days' };
const count = (root: string) => {
  const s = openMsgStoreReadOnly(join(root, 'msg', 'messages.db'));
  try { return (s.db.query("SELECT count(*) AS n FROM msg_messages WHERE recipient = 'GUARDIAN'").get() as { n: number }).n; } finally { s.close(); }
};

test('excursions are host-scoped, retain state across unreadable laps, and recover at the cap', () => {
  const root = mkdtempSync(join(tmpdir(), 'file-watcher-'));
  try {
    expect(recordFileWatcherMemory(root, 'a', reading, 8)).toBe('alerted');
    expect(recordFileWatcherMemory(root, 'a', reading, 8)).toBe('suppressed');
    expect(recordFileWatcherMemory(root, 'b', reading, 8)).toBe('alerted');
    expect(recordFileWatcherMemory(root, 'a', { ...reading, gb: 8 }, 8)).toBe('recovered');
    expect(recordFileWatcherMemory(root, 'a', { ...reading, gb: 0 }, 8)).toBe('recovered');
    expect(recordFileWatcherMemory(root, 'a', reading, 8)).toBe('alerted');
    expect(count(root)).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mail and latch roll back together after a cut between them', () => {
  const root = mkdtempSync(join(tmpdir(), 'file-watcher-cut-'));
  try {
    const s = openMsgStore(join(root, 'msg', 'messages.db'));
    s.db.exec('CREATE TABLE homeostasis_file_watcher_alerts (host TEXT PRIMARY KEY, active INTEGER NOT NULL)');
    s.db.exec("CREATE TRIGGER fail_file_watcher BEFORE INSERT ON homeostasis_file_watcher_alerts BEGIN SELECT RAISE(ABORT, 'cut'); END");
    s.close();
    expect(() => recordFileWatcherMemory(root, 'a', reading, 8)).toThrow();
    expect(count(root)).toBe(0);
    const repaired = openMsgStore(join(root, 'msg', 'messages.db'));
    repaired.db.exec('DROP TRIGGER fail_file_watcher'); repaired.close();
    expect(recordFileWatcherMemory(root, 'a', reading, 8)).toBe('alerted');
    expect(count(root)).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes racing the same excursion send one message', async () => {
  const root = mkdtempSync(join(tmpdir(), 'file-watcher-race-'));
  try {
    const s = openMsgStore(join(root, 'msg', 'messages.db')); s.close();
    const mod = resolve(import.meta.dir, 'file-watcher-alert.ts');
    const code = `import { recordFileWatcherMemory } from ${JSON.stringify(mod)}; console.log(recordFileWatcherMemory(${JSON.stringify(root)}, 'a', {gb:9,uptime:'up 4 days'}, 8));`;
    const children = [Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' }), Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' })];
    const outputs = await Promise.all(children.map(async child => ({ status: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() })));
    expect(outputs.map(o => [o.status, o.err])).toEqual([[0, ''], [0, '']]);
    expect(outputs.map(o => o.out).sort()).toEqual(['alerted', 'suppressed']);
    expect(count(root)).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
