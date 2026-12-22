import { expect, test } from 'bun:test';
import { proveBrowserParity } from './GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.js';
import { Command } from 'commander';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerDesktopVerbs, type BrowserDoorDeps } from '../../../cli/browser-door.js';
import { browserParitySweep } from '../../../cli/browser-parity.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../../../tool-runtime/desktop-browser-catalog.js';

// Synthetic transport at the real CLI door. This proves sweep behavior, not Windows hardware parity.
// Process lifecycle/setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a (no process ownership changes).
const verbs = DESKTOP_BROWSER_TOOL_NAMES.map(name => name.slice('desktop_browser_'.length));
test('CLI executes supplied cases, continues after failure, and automatically emits missing failure cells', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-parity-'));
  try {
    const file = join(dir, 'cases.json');
    writeFileSync(file, JSON.stringify([
      { verb: 'state', args: {} }, { verb: 'snapshot', args: {} }, { verb: 'screenshot', args: {} },
    ]));
    const calls: string[] = [];
    const remote: BrowserDoorDeps['remote'] = async (host, verb) => {
      expect(host).toBe('synthetic-windows');
      calls.push(verb);
      if (verb === 'snapshot') throw new Error('private-canary');
      return { ok: true, output: 'private-canary' };
    };
    const cli = new Command();
    let output = '';
    let code = 0;
    registerDesktopVerbs(cli, s => { output = s; }, n => { code = n; }, { remote });
    await cli.parseAsync(['parity', file, '--host', 'synthetic-windows'], { from: 'user' });
    const report = JSON.parse(output);
    expect(calls).toEqual(['state', 'snapshot', 'screenshot']);
    expect(code).toBe(1);
    expect(report.rows).toHaveLength(verbs.length);
    expect(report.failures).toHaveLength(verbs.length - 2);
    expect(report.failures).toContainEqual({ cell: 'BROWSER-PARITY-SNAPSHOT', host: 'synthetic-windows',
      verb: 'snapshot', reason: 'browser-unavailable', next: 'Inspect this verb on the target host and rerun.' });
    expect(report.rows.find((row: { verb: string }) => row.verb === 'open').code).toBe('missing-case');
    expect(output).not.toContain('private-canary');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('complete sweep requires strict success from every verb, not truthy or absent success', async () => {
  const cases = verbs.map(verb => ({ verb, args: {} }));
  const visited: string[] = [];
  const green = await browserParitySweep('synthetic-windows', cases, async verb => {
    visited.push(verb); return { ok: true };
  });
  expect(visited).toEqual(verbs);
  expect(green.ok).toBe(true);
  expect(green.failures).toEqual([]);
  for (const reply of [{ ok: false }, { ok: 'true' }, {}]) {
    const red = await browserParitySweep('synthetic-windows', cases, async verb => verb === 'click' ? reply : { ok: true });
    expect(red.ok).toBe(false);
    expect(red.failures.map(row => row.verb)).toEqual(['click']);
  }
});

test('malformed or duplicate cases are rejected before any browser effect', async () => {
  let effects = 0;
  for (const cases of [null, [{ verb: 'unknown', args: {} }], [{ verb: 'state', args: [] }],
    [{ verb: 'state', args: {} }, { verb: 'state', args: {} }]]) {
    await expect(browserParitySweep('synthetic-windows', cases, async () => { effects++; return { ok: true }; })).rejects.toThrow();
  }
  expect(effects).toBe(0);
});

test('all catalog verbs cross the real door with pinned cases and remote failure evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-parity-all-'));
  try {
    await proveBrowserParity(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const edge of ['host-loss', 'missing-success'] as const) {
  test(`L2 recipe ${edge} stays red while remaining catalog verbs execute`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-parity-edge-'));
    try { await proveBrowserParity(dir, edge); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
