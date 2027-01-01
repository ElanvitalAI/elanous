import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './failure-close-waits-for-conductor.js';

test.serial('failure close records the conductor holder while a test-green close waits', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-close-regression-'));
  const events: { name: string; data: Record<string, unknown> }[] = [];
  try {
    const recorder = { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) };
    const scene = simWorldScenarios.find(item => item.id === 'FAILURE-CLOSE-WAITS-FOR-CONDUCTOR');
    expect(scene).toBeDefined();
    expect(await scene!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events.find(event => event.name === 'failure-close-check' && event.data.id === 'C1')?.data).toMatchObject({
      expected: 'closed with original proof',
      observed: 'closed with original proof',
      ok: true,
    });
    expect(events.filter(event => event.name === 'failure-close-check').every(event => event.data.ok === true)).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test.serial('failure close refuses an unavailable origin main ref with a concrete reason', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-close-missing-main-'));
  const bin = mkdtempSync(join(tmpdir(), 'failure-close-missing-main-bin-'));
  const git = join(bin, 'git');
  const previousPath = process.env.PATH;
  try {
    writeFileSync(git, '#!/bin/sh\nprintf "fatal: origin/main unavailable\\n" >&2\nexit 128\n');
    chmodSync(git, 0o755);
    process.env.PATH = `${bin}:${previousPath ?? ''}`;
    const scene = simWorldScenarios.find(item => item.id === 'FAILURE-CLOSE-WAITS-FOR-CONDUCTOR');
    expect(scene).toBeDefined();
    const result = await scene!.run({ universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.diff).toContain('origin/main unavailable');
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(bin, { recursive: true, force: true });
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
