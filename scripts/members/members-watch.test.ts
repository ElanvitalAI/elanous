import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadMembersWatchPolicy, readMembersServer, runCheck, type MembersLook } from './members-watch.js';

const HOUR = 3_600_000, T0 = Date.parse('2026-12-30T00:00:00Z');

test('a snapshot that did not come and a full disk are said once a day, and at once when they come back', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'members-watch-')), sent: string[] = [];
  let now = T0, look: MembersLook = { snapshotAt: T0 - 29 * HOUR, freeGib: 20 };
  const check = () => runCheck({ stateDir }, { look: () => look, now: () => now, send: text => { sent.push(text); return true; } });
  try {
    await check(); expect(sent).toEqual([]);
    now += 2 * HOUR; await check(); await check();
    expect([sent.length, sent[0]!.includes('31시간 전')]).toEqual([1, true]);
    look = { ...look, freeGib: 13 }; await check(); // a second fault does not wait for the first
    expect([sent.length, sent[1]!.includes('13.0 GiB'), sent[1]!.includes('시간 전')]).toEqual([2, true, false]);
    now += 24 * HOUR; await check(); expect(sent.length).toBe(3);
    look = { snapshotAt: now, freeGib: 20 }; await check(); look = { snapshotAt: null, freeGib: 20 }; await check();
    expect([sent.length, sent[3]!.includes('하나도 없습니다')]).toEqual([4, true]);
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
});

test('a message that did not go out is tried again, and a look that failed is not a healthy server', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'members-watch-')), look = () => ({ snapshotAt: null, freeGib: 20 }), sent: string[] = [];
  try {
    await expect(runCheck({ stateDir }, { look, now: () => T0, send: () => false })).rejects.toThrow('not sent');
    await runCheck({ stateDir }, { look, now: () => T0, send: text => { sent.push(text); return true; } });
    expect(sent.length).toBe(1);
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
  const policy = loadMembersWatchPolicy();
  expect(() => readMembersServer(policy, args => args[1] === 'ssh' ? 'no such file' : '')).toThrow('was not read');
  expect(readMembersServer(policy, args => args[1] === 'ssh' ? 'free 21474836480\n' : '2026-12-29T09:45:37.000-08:00\n')).toEqual({ snapshotAt: Date.parse('2026-12-29T17:45:37Z'), freeGib: 20 });
});

test('the trigger runs this check every hour, under the guardian', async () => {
  const read = async (path: string) => Bun.YAML.parse(await Bun.file(resolve(import.meta.dir, '../..', path)).text()) as any;
  const graph = await read('graphs/triggers/members-watch.yaml');
  expect(graph.loop.trigger.cron).toBe('25 * * * *');
  expect(graph.nodes[0].with.command).toContain('scripts/members/members-watch.ts check --state-dir {stateRoot}/loops/members-watch');
  expect((await read('graphs/loop-agents/guardian/agent.yaml')).supervises.some((row: { graph: string }) => row.graph === 'members-watch')).toBe(true);
});
