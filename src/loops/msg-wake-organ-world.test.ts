import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSeatPaneAddress, wakeRecipient, type WakeDeps } from './msg-wake.js';
import { loadSeatQuietPolicy } from '../seat/seat-quiet-policy.js';

// ORGAN-WAKE-READS-TEST-WORLD: nexus starts its organs with ELANOUS_STATE_DIR=~/.elanous-hqstate, and ~/.elanous is a link to it. The two
// names were compared as text, so every knock an organ sent from 2026-12-20 16:58 KST ended as «skipped-test-universe» (DSP: 438).
const roots: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'wake-world-')); roots.push(d); return d; };
afterEach(() => { for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Asks a fresh process, started the way nexus starts an organ, whether its knocks are real and where it reads the seat folders. */
function organ(state: 'hqstate' | 'elsewhere') {
  const home = temp(); mkdirSync(join(home, '.elanous-hqstate')); mkdirSync(join(home, 'elsewhere')); symlinkSync(join(home, '.elanous-hqstate'), join(home, '.elanous'));
  const root = join(home, state === 'hqstate' ? '.elanous-hqstate' : 'elsewhere');
  const code = `const w = await import(${JSON.stringify(join(import.meta.dir, 'msg-wake.ts'))}); console.log(JSON.stringify([w.isLiveWakeUniverse(), w.resolveSeatStateRoot()]))`;
  const { ELANOUS_TEST_USER_HOME: _h, ELANOUS_TEST_USER_HOME_PID: _p, ELANOUS_MSG_WAKE_LIVE: _l, ...env } = process.env;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...env, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  return { home, root, answer: JSON.parse(r.stdout.trim().split('\n').at(-1) || 'null') as [boolean, string] };
}
test('an organ started by nexus knocks for real; a test world still does not', () => {
  const live = organ('hqstate');
  expect(live.answer).toEqual([true, join(live.home, 'elanous-hq', 'seat-state')]);
  const other = organ('elsewhere');
  expect(other.answer).toEqual([false, join(other.root, 'seat-state')]);
});

type View = { state?: string; inputEmpty?: boolean; attached?: boolean; personKeyAt?: number };
const NOW = Date.parse('2026-12-23T01:00:00Z');
function hands(views: Record<string, View>, knockSeatsMax: number) {
  const root = temp(); const knocked: string[] = [];
  const names = Object.keys(views); const at = (name: string) => `w1/t${names.indexOf(name) + 1}/p1`;
  let now = NOW;
  const deps: WakeDeps = { seatStateRoot: join(root, 'seats'), stateRoot: root, live: true, now: () => now, loopAgentOf: () => null,
    knockLimits: () => ({ knockSeatsMax, personIdleMin: 30 }),
    elsRequest: async r => {
      if (r.op === 'ls') return { exitCode: 0, message: JSON.stringify({ panes: names.map(n => ({ address: at(n), pane: n })) }) };
      const pane = (r as { pane: string }).pane;
      if (r.op === 'status') return { exitCode: 0, message: JSON.stringify({ state: 'idle', inputEmpty: true, ...views[pane] }) };
      if (r.op === 'send-verified') { knocked.push(pane); return { exitCode: 0, message: 'turn started' }; }
      return { exitCode: 1, message: `unexpected ${r.op}` };
    } };
  for (const n of names) registerSeatPaneAddress({ address: n, paneId: `els:${at(n)}`, kind: 'els', host: 'local', enableWake: true }, deps);
  return { knocked, later: (min: number) => { now += min * 60_000; }, knock: async (n: string) => { const o = await wakeRecipient(n, 1, { from: 'DSP', kind: 'coord' }, deps); return [o.result, o.reason]; } };
}

test('a pane a person watches or just typed in, and a pane whose turn runs, are left alone', async () => {
  const h = hands({ WATCHED: { attached: true }, TYPED: { personKeyAt: NOW - 5 * 60_000 }, RUNNING: { state: 'working' }, DRAFT: { inputEmpty: false }, FREE: { attached: false, personKeyAt: NOW - 31 * 60_000 } }, 6);
  expect(await h.knock('WATCHED')).toEqual(['busy', 'person-watching']);
  expect(await h.knock('TYPED')).toEqual(['busy', 'person-typed-recently']);
  expect((await h.knock('RUNNING'))[0]).toBe('busy');
  expect((await h.knock('DRAFT'))[0]).toBe('busy');
  expect((await h.knock('FREE'))[0]).toBe('injected');
  expect(h.knocked).toEqual(['FREE']);
});

test('one window knocks at most the policy number of seats; a seat that was busy uses no place; the next window goes on', async () => {
  const h = hands({ BUSY: { state: 'working' }, A: {}, B: {}, C: {} }, 2);
  expect((await h.knock('BUSY'))[0]).toBe('busy');
  expect([(await h.knock('A'))[0], (await h.knock('B'))[0], (await h.knock('C'))[0]]).toEqual(['injected', 'injected', 'debounced']);
  h.later(6);
  expect((await h.knock('C'))[0]).toBe('injected');
  expect(h.knocked).toEqual(['A', 'B', 'C']);
});

test('the shipped policy bounds the knocks', () => {
  const p = loadSeatQuietPolicy({ overlay: doc => doc }).mailWake;
  expect([p.knockSeatsMax, p.personIdleMin]).toEqual([6, 30]);
});
