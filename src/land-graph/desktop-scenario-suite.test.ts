import { test, expect } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { desktopAtCut, loadSuite, menuEntriesFor, readLedger, runDesktopScenarioSuite, type Screen } from './desktop-scenario-suite.js';

import { recordedMenu } from '../ux-sim/sim-world/desktop/desktop-menu-recording.js';

const suite = loadSuite();
const menu = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/desktop-app-menu.yaml'), 'utf8'));
const hosts = Object.fromEntries(suite.os.map(os => [os, os]));
const vault = { async inject() { return true; } };
const good: Screen = { async play(os, _flow, step) { return { ok: true, frame: 'frame', ...(step.do === 'menu' ? { menuEntries: menuEntriesFor(os, menu) } : {}) }; } };
async function inDir(fn: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-suite-'));
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('observed missing and forbidden menus fail, missing observation is not a pass', () => inDir(async dir => {
  for (const mode of ['missing', 'forbidden', 'unavailable'] as const) {
    const screen: Screen = { async play(os, flow, step) {
      if (os === 'darwin' && flow === 'menu-two-level' && step.do === 'menu') {
        if (mode === 'unavailable') return { ok: true, frame: 'menu' };
        const entries = menuEntriesFor(os, menu);
        return { ok: true, frame: 'bad menu', menuEntries: mode === 'missing' ? [] : [...entries, 'File > Development environment > Linux side (WSL)…'] };
      }
      return good.play(os, flow, step);
    } };
    const run = await runDesktopScenarioSuite({ dir, cut: 'abcdef12', hosts, screen, vault });
    expect(run.receipts.find(r => r.os === 'darwin' && r.flow === 'menu-two-level')?.result).toBe(mode === 'unavailable' ? 'missing' : 'fail');
    expect(run.table.verdict).toBe(mode === 'unavailable' ? 'missing' : 'fail');
  }
}));

test('shared screen flows and concurrent runs do not overlap; ledger IDs and sequences increase', () => inDir(async dir => {
  let active = 0;
  let peak = 0;
  const screen: Screen = { async play(os, flow, step) {
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 1));
    const out = await good.play(os, flow, step); active--; return out;
  } };
  const args = { dir, cut: 'abcdef12', hosts, screen, vault };
  const runs = await Promise.all([runDesktopScenarioSuite(args), runDesktopScenarioSuite(args)]);
  expect(peak).toBe(1);
  expect(runs.map(r => r.runId).sort()).toEqual([1, 2]);
  const ledger = readLedger(dir);
  expect(ledger.map(r => r.seq)).toEqual(Array.from({ length: 42 }, (_, i) => i + 1));
  expect(ledger.filter(r => r.kind === 'gate-table').length).toBe(2);
}));

test('vault exceptions and arbitrary screen throws preserve remaining receipts and gate', () => inDir(async dir => {
  const screen: Screen = { async play(os, flow, step) {
    if (os === 'win32' && flow === 'chat-turn') throw 'private';
    if (os === 'darwin' && flow === 'right-browser') throw null;
    return good.play(os, flow, step);
  } };
  const run = await runDesktopScenarioSuite({ dir, cut: 'abcdef12', hosts, screen, vault: { async inject() { throw new Error('private'); } } });
  expect(run.receipts.filter(r => r.result === 'needs-human').map(r => r.flow)).toEqual(['login', 'login']);
  expect(run.table.counts).toEqual({ pass: 16, fail: 2, missing: 0, 'needs-human': 2 });
  expect(readLedger(dir)).toHaveLength(21);
  expect(JSON.stringify(readLedger(dir))).not.toContain('private');
}));

// Exercise the real desktop entry and default exchange; only the ssh executable is replaced.
test('default SSH exchange preserves observed menus on both operating systems', () => inDir(async dir => {
  const ssh = join(dir, 'ssh');
  const recordings = Object.fromEntries(suite.os.map(os => [os, recordedMenu(os)]));
  writeFileSync(ssh, `#!${process.execPath}\nconst menus = ${JSON.stringify(recordings)};
let input = '';
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  const request = JSON.parse(input);
  process.stdout.write(JSON.stringify({ cut: request.cut, flow: request.flow, step: request.step.id, ok: true, frame: 'recorded-frame', ...(request.step.do === 'menu' ? { menuEntries: menus[request.os] } : {}) }));
});
`);
  chmodSync(ssh, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dir}:${previousPath ?? ''}`;
  try {
    const facts = suite.os.map((os, i) => ({ host: `sim-${i}`, tags: [suite.hosts[os]!], health: 'healthy' as const, hq: false, paid: false, paidApproved: false }));
    const table = await desktopAtCut('abcdef12', join(dir, 'ledger'), facts);
    const rows = table.rows.filter(row => row.flow === 'menu-two-level');
    expect(rows.map(row => [row.os, row.result])).toEqual(suite.os.map(os => [os, 'pass']));
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
  }
}));
