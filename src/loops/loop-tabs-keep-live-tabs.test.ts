// LOOP-TABS-KEEP-LIVE-TABS (12-25): an install's `trigger-register` step ran 738 s closing and reopening the organ screens one by one,
// and nine of them ended up open twice.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { keptLoopViewPane, planLoopViewTabs, writeLoopViewTab } from '../loop-agent/v3/loop-view.js';
import { parseLoopTabsPolicy } from '../els/loop-agents.js';
import { stepBudget } from './step-budget.js';
import { reconcileLoopTabs, registerTriggerCommands, startLoopTabsPass, type LoopTabsEls } from './trigger-cli.js';

const repo = resolve(import.meta.dir, '../..');
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'loop-tabs-keep-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const view = (tab: string, bin: string, extra: object = {}) => ({ tab, title: 'DISPATCH', workspace: 'TC', address: `els:wtc/${tab}/p`, state: 'working',
  command: ['bun', bin, 'loop', 'view', 'dsp'], ...extra });

function install(): { old: string; now: string; current: string } {
  const bin = (build: string) => { const at = join(dir, 'versions', build, 'bin'); mkdirSync(at, { recursive: true }); writeFileSync(join(at, 'elanous.mjs'), ''); return join(at, 'elanous.mjs'); };
  const old = bin('old'), now = bin('now');
  symlinkSync(join(dir, 'versions', 'now'), join(dir, 'current'));
  return { old, now, current: join(dir, 'current', 'bin', 'elanous.mjs') };
}

test('the build decides whether a screen is old, not how its path is written', () => {
  const at = install();
  const plan = (pane: object) => planLoopViewTabs([{ agent: 'dsp', ws: 'TC' }], { panes: [pane], workspaces: [] } as never, new Map([['dsp', 'DISPATCH']]), { currentBin: at.current });
  expect(plan(view('t1', at.now))).toEqual({ open: [], close: [] });
  expect(plan(view('t1', at.current))).toEqual({ open: [], close: [] });
  expect(plan(view('t1', at.old)).close).toEqual([{ tab: 't1', agent: 'dsp' }]);
  expect(plan(view('t1', at.old, { viewerCount: 1 }))).toEqual({ open: [], close: [] }); // somebody is looking at it
  // …also in another space, and also when a newer twin is open: the twin goes, not the tab somebody has in front of them
  expect(plan(view('t1', at.now, { viewerCount: 1, workspace: 'OP', address: 'els:wop/t1/p' }))).toEqual({ open: [], close: [] });
  const two = planLoopViewTabs([{ agent: 'dsp', ws: 'TC' }], { panes: [view('t1', at.now), view('t2', at.old, { viewerCount: 1 })], workspaces: [] } as never, new Map([['dsp', 'DISPATCH']]), { currentBin: at.current });
  expect(two).toEqual({ open: [], close: [{ tab: 't1', agent: 'dsp' }] });
  expect(keptLoopViewPane('dsp', 'TC', { panes: [view('t1', at.now)], workspaces: [] } as never, at.current)?.tab).toBe('t1'); // `els loop open` focuses it
});

const world = (answer: (args: string[]) => number | null, more: object[] = []) => {
  const calls: string[][] = [];
  const els: LoopTabsEls = (args) => {
    calls.push(args);
    if (args[0] === 'ls') return { status: 0, stderr: '', stdout: JSON.stringify({ workspaces: [{ id: 'wgrd', name: 'GRD' }, { id: 'wtc', name: 'TC' }],
      panes: [view('t-old', '/gone/versions/old/bin/elanous.mjs'), ...more] }) };
    return { status: answer(args), stdout: '', stderr: '' };
  };
  writeLoopViewTab(dir, { agent: 'dsp', open: true });
  return { els, calls, opened: () => calls.filter((c) => c[0] === 'new' && c.includes('dsp')), closed: () => calls.filter((c) => c[1] === 'close') };
};
const pass = (els: LoopTabsEls, extra: object = {}) => reconcileLoopTabs(repo, dir, { els, hqHere: false, organViewPolicyPath: null, ...extra });

test('a screen whose old tab did not close is not opened a second time', async () => {
  const slow = world((args) => (args[1] === 'close' ? null : 0));
  expect((await pass(slow.els)).done).toContain('left for the next pass: view dsp (its old tab did not close)');
  expect(slow.opened()).toEqual([]);
  // a list tab that did not close is not opened a second time either
  const list = world((args) => (args[1] === 'close' ? null : 0), [{ tab: 'l', title: '↻ loops (1)', workspace: 'TC', address: 'els:wtc/l/p' }]);
  await pass(list.els);
  expect(list.calls.filter((c) => c.includes('loops'))).toEqual([]);
  const well = world(() => 0);
  await pass(well.els);
  expect([well.closed().length, well.opened().length]).toEqual([1, 1]);
});

test('a pass that is out of time touches no further screen and names what is left', async () => {
  const w = world(() => 0);
  const r = await pass(w.els, { budget: { ...stepBudget(null), left: () => 0 } });
  expect(r.done).toContain('left for the next pass: view dsp');
  expect(w.calls).toEqual([['ls']]); // not the list tabs either
  let asked = 0;
  const half = world(() => 0);
  await pass(half.els, { budget: { ...stepBudget(null), left: () => (asked++ < 2 ? 1 : 0) } });
  expect([half.closed().length, half.opened().length]).toEqual([1, 0]); // the time ran out between a close and its open
  expect(parseLoopTabsPolicy(readFileSync(join(repo, 'graphs/policies/loop-tabs.yaml'), 'utf8')).passBudgetMs).toBeGreaterThan(0);
  expect(() => parseLoopTabsPolicy('version: 1\ntabs: { space: GRD, pass_budget_sec: 0 }')).toThrow('pass_budget_sec');
});

test('the install starts the pass and does not wait for it', async () => {
  const root = join(dir, 'pkg'), seen = join(dir, 'seen');
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(join(root, 'bin', 'elanous.mjs'), `await Bun.sleep(1500); await Bun.write(${JSON.stringify(seen)}, process.argv.slice(2).join(' '));`);
  const pid = await startLoopTabsPass(root, dir);
  expect(pid).toBeGreaterThan(0);
  expect(existsSync(seen)).toBe(false); // still running: the caller is already back
  // wait-reason: the detached pass is another process; it says it ran by writing one file
  for (const until = Date.now() + 20_000; !existsSync(seen) && Date.now() < until;) await Bun.sleep(50);
  expect(readFileSync(seen, 'utf8')).toBe(`loop trigger tabs --state-root ${dir}`);
}, 30_000);

test('two passes never run over one listing: the second leaves, and a dead holder does not block', async () => {
  const run = async (els: LoopTabsEls): Promise<string[]> => {
    const out: string[] = []; const log = console.log; console.log = (...a: unknown[]) => { out.push(a.join(' ')); };
    try {
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root: repo, stateRoot: dir, hqHere: false, els });
      await p.parseAsync(['loop', 'trigger', 'tabs'], { from: 'user' });
    } finally { console.log = log; }
    return out;
  };
  const lock = join(dir, 'els', 'loop-tabs.lock');
  mkdirSync(join(dir, 'els'), { recursive: true });
  writeFileSync(lock, `${process.ppid}:other\n`);
  const held = world(() => 0);
  expect(await run(held.els)).toEqual(['loop tabs: another pass is running']);
  expect(held.calls).toEqual([]);
  const dead = Bun.spawnSync(['true']).pid;
  writeFileSync(lock, `${dead}:gone\n`);
  const free = world(() => 0);
  await run(free.els);
  expect(free.opened().length).toBe(1);
  expect(existsSync(lock)).toBe(false);
});
