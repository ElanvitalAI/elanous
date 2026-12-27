import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './s58-006-scenes.js';

const temps: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function makeContext(universeRoot: string): SimWorldScenarioContext {
  return {
    world: 'supervisors',
    scenarioId: 'NETWORK-PREFLIGHT-CHECK-KO-WINHTTP',
    seed: 1,
    engine: 'legacy',
    universeRoot,
    recorder: {
      event: () => {},
      step: () => {},
      seam: () => {},
      onNodeEntry: () => {},
      onProgress: () => {},
      nodeLifecycle: () => {},
      wrapSeams: <T extends object>(seams: T): T => seams,
      wrapClaimStore: store => store,
      finalize: () => ({ ok: true, dir: universeRoot }),
    },
    random: () => 0.5,
    device: <T>(id: string): T => {
      throw new Error(`unexpected device lookup: ${id}`);
    },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('NETWORK-PREFLIGHT-CHECK-KO-WINHTTP', () => {
  const scenario = simWorldScenarios.find(s => s.id === 'NETWORK-PREFLIGHT-CHECK-KO-WINHTTP');

  test('fails when pwsh exits non-zero even if a prior green network-preflight.json exists', async () => {
    expect(scenario).toBeDefined();
    const universeRoot = makeTemp('s58-006-stale-fail-');
    const binDir = makeTemp('s58-006-fake-pwsh-');
    const fakePwsh = join(binDir, 'pwsh');
    writeFileSync(fakePwsh, '#!/bin/sh\nexit 1\n');
    chmodSync(fakePwsh, 0o755);

    writeFileSync(
      join(universeRoot, 'network-preflight.json'),
      JSON.stringify({ proxy: { env: [], winhttp: null, userProxy: null, detected: false } }),
    );

    const prevPath = process.env.PATH ?? '';
    process.env.PATH = `${binDir}:${prevPath}`;
    try {
      const outcome = await scenario!.run(makeContext(universeRoot));
      expect(outcome.ok).toBe(false);
    } finally {
      process.env.PATH = prevPath;
    }
  });

  test('fails when pwsh does not produce a new report even if a prior green network-preflight.json exists', async () => {
    expect(scenario).toBeDefined();
    const universeRoot = makeTemp('s58-006-stale-noop-');
    const binDir = makeTemp('s58-006-noop-pwsh-');
    const fakePwsh = join(binDir, 'pwsh');
    writeFileSync(fakePwsh, '#!/bin/sh\nexit 0\n');
    chmodSync(fakePwsh, 0o755);

    writeFileSync(
      join(universeRoot, 'network-preflight.json'),
      JSON.stringify({ proxy: { env: [], winhttp: null, userProxy: null, detected: false } }),
    );

    const prevPath = process.env.PATH ?? '';
    process.env.PATH = `${binDir}:${prevPath}`;
    try {
      const outcome = await scenario!.run(makeContext(universeRoot));
      expect(outcome.ok).toBe(false);
    } finally {
      process.env.PATH = prevPath;
    }
  });

  test('removes stale report and validates the newly generated report on normal pwsh run', async () => {
    expect(scenario).toBeDefined();
    const universeRoot = makeTemp('s58-006-stale-ok-');
    const reportPath = join(universeRoot, 'network-preflight.json');
    writeFileSync(
      reportPath,
      JSON.stringify({ stale: true, proxy: { env: [], winhttp: 'http://stale:8080', userProxy: null, detected: true } }),
    );

    const outcome = await scenario!.run(makeContext(universeRoot));

    expect(outcome.ok).toBe(true);
    const parsed = JSON.parse(readFileSync(reportPath, 'utf8').replace(/^\uFEFF/, '')) as {
      stale?: boolean;
      proxy: { winhttp: string | null; detected: boolean };
    };
    expect(parsed.stale).toBeUndefined();
    expect(parsed.proxy.winhttp).toBeNull();
    expect(parsed.proxy.detected).toBe(false);
  });
});
