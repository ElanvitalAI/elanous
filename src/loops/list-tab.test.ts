import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLoopViewVisibility, loopViewVisibility } from '../els/loop-view-visibility.js';
import { restsUnseen } from '../els/update-all.js';
import { planLoopTabs } from '../els/loop-agents.js';
import { drawWhileSeen, terminalUsed, untouchedOldLists, type ListPane } from './list-tab.js';

const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'list-tab-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const until = async (what: () => boolean) => { for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(10); expect(what()).toBe(true); };

test('a list nobody looks at reads and draws nothing, draws at once when somebody comes, and rests again', async () => {
  const views = createLoopViewVisibility(dir(), e => { throw e; }), place = views.register('p1')!;
  let draws = 0, asked = 0, ended = false;
  const run = drawWhileSeen({ visibility: loopViewVisibility(place), everyMs: 20, ended: () => ended, changed: () => { asked++; return true; }, draw: async () => { draws++; } });
  await Bun.sleep(200);
  expect([draws, asked]).toEqual([0, 0]);
  const leave = views.attach('p1')!;
  await until(() => draws >= 3);
  leave(); await Bun.sleep(150);
  const rested = [draws, asked]; await Bun.sleep(200);
  expect([draws, asked]).toEqual(rested);
  const again = views.attach('p1')!; await until(() => draws > rested[0]!);
  ended = true; await run; again();
});

test('without a server that tells, the list draws as before: once, then at each change', async () => {
  let draws = 0, news = false, ended = false;
  const run = drawWhileSeen({ everyMs: 10, ended: () => ended, changed: () => news, draw: async () => { draws++; news = false; } });
  await Bun.sleep(80); expect(draws).toBe(1);
  news = true; await until(() => draws === 2);
  ended = true; await run;
});

test('the server tells both lists and the loop views, nothing else', () => {
  const run = (...args: string[]) => ['bun', '/x/bin/elanous.mjs', ...args];
  expect([run('loop', 'trigger', 'loops', 'GRD'), run('loop', 'trigger', 'triggers', 'GRD'), run('loop', 'view', 'dsp')].map(restsUnseen)).toEqual([true, true, true]);
  expect([run('loop', 'trigger', 'watch', 'x'), run('loop', 'trigger', 'list'), ['zsh'], undefined].map(restsUnseen)).toEqual([false, false, false, false]);
});

test('only an own list of an older version that nobody ever used is renewed', () => {
  const home = dir(), at = (v: string) => { const d = join(home, 'versions', v, 'node_modules/elanous'); mkdirSync(d, { recursive: true }); return d; };
  const now = at('2'), old = at('.retired-1'); symlinkSync(join(home, 'versions/2'), join(home, 'current'));
  const root = join(home, 'current/node_modules/elanous');
  const pane: ListPane = { tab: 't1', state: 'working', reach: 'local', cwd: old, pid: 7, viewerCount: 0, command: ['bun', join(root, 'bin/elanous.mjs'), 'loop', 'trigger', 'loops', 'GRD'] };
  const renewed = (change: Partial<ListPane>, used = false) => untouchedOldLists([{ ...pane, ...change }], root, () => used).size === 1;
  expect(renewed({})).toBe(true);
  expect(renewed({ cwd: join(home, 'versions/gone/node_modules/elanous') })).toBe(true);
  for (const change of [{ cwd: now }, { cwd: '/home/somebody' }, { viewerCount: 1 }, { viewerCount: undefined }, { personKeyAt: 1 }, { pid: undefined }, { state: 'exited' }, { reach: 'remote' },
    { command: ['bun', join(root, 'bin/elanous.mjs'), 'loop', 'view', 'dsp'] }, { command: ['zsh'] }] as Partial<ListPane>[]) expect(renewed(change)).toBe(false);
  expect(renewed({}, true)).toBe(false);
});

test('a renewed list leaves the other one alone when somebody used that', () => {
  const panes = [{ tab: 'a', title: '↻ loops (2)', workspace: 'GRD', address: 'els:w/a/p' }, { tab: 'b', title: '⏱ triggers (3)', workspace: 'GRD', address: 'els:w/b/p' }];
  const plan = (renew: string[]) => { const p = planLoopTabs({ loops: 2, triggers: 3 }, panes, { id: 'w', name: 'GRD', declared: 'GRD' }, new Set(renew)); return [p.close.map(c => c.tab), p.open.map(o => o.kind)]; };
  expect(plan([])).toEqual([[], []]);
  expect(plan(['a'])).toEqual([['a'], ['loops']]);
  expect(plan(['a', 'b'])).toEqual([['a', 'b'], ['loops', 'triggers']]);
});

test('a terminal counts as used once a key reached its program, and when it cannot be told', async () => {
  const said: string[] = [];
  const child = Bun.spawn(['cat'], { terminal: { cols: 80, rows: 24, data(_t: unknown, d: Uint8Array) { said.push(new TextDecoder().decode(d)); } } } as never) as unknown as { pid: number; terminal: { write(s: string): void }; kill(): void; exited: Promise<number> };
  try {
    await Bun.sleep(12_000);   // the kernel notes a read of a terminal in steps of 8 seconds
    expect(terminalUsed(child.pid)).toBe(false);
    child.terminal.write('x\n');
    await until(() => said.join('').includes('x'));
    await until(() => terminalUsed(child.pid));
  } finally { child.kill(); await child.exited; }
  expect(terminalUsed(child.pid)).toBe(true);
}, 40_000);
