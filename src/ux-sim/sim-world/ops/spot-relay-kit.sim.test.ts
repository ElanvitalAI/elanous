import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './spot-relay-kit.js';

test('onboarded spot runs tool and final relay turns without a URL override', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-relay-kit-test-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as SimWorldScenarioContext['recorder'];
    const result = await simWorldScenarios[0]!.run({ world: 'ops', scenarioId: 'SPOT-RELAY-KIT',
      engine: 'graph', seed: 1, universeRoot: root, random: () => 0,
      readProduct: () => { throw new Error('Unexpected product read'); },
      device: () => { throw new Error('No device expected'); }, recorder });
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'relay-mission', data: { turns: 2, code: 0 } });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('spot relay keeps its baseline separate from the mission commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-relay-baseline-'));
  try {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    const result = await simWorldScenarios[0]!.run({
      world: 'ops', scenarioId: 'SPOT-RELAY-KIT', engine: 'graph', seed: 1,
      universeRoot: root, random: () => 0, recorder,
      readProduct: () => { throw new Error('Unexpected product read'); },
      device: () => { throw new Error('No device expected'); },
    });
    expect(result).toEqual({ ok: true });
    const spots = join(root, 'fresh', 'spots');
    const cwd = join(spots, readdirSync(spots)[0]!, 'work');
    const git = (...args: string[]) => Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
    const count = git('rev-list', '--count', 'refs/remotes/origin/main..HEAD');
    expect(count.exitCode).toBe(0);
    expect(count.stdout.toString().trim()).toBe('1');
    const base = git('show', '-s', '--format=%s', 'refs/remotes/origin/main');
    expect(base.exitCode).toBe(0);
    expect(base.stdout.toString().trim()).toBe('base');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
