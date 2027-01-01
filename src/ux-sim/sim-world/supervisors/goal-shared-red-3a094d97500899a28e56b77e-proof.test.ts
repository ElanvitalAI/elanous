import { expect, test } from 'bun:test';
import { spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-shared-red-3a094d97500899a28e56b77e-proof.js';

test('the union-spec proof accepts the real focused ratchet result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-proof-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0].run({
      universeRoot: root,
      readProduct: (path: string) => readFileSync(path, 'utf8'),
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as any);
    expect(result.ok).toBe(true);
    expect(events.find(event => event.name === 'union-spec-ratchet.check')?.data).toEqual({
      path: 'src/kit/union-spec/union-spec-ratchet.test.ts',
      test: 'every graphs/unions YAML passes schema and semantic lint',
      exitCode: 0,
      passed: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the real proof stamps the child root with its own provenance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-proof-provenance-'));
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = join(root, 'other');
  process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
  const originalSpawn = Bun.spawnSync;
  let childEnv: NodeJS.ProcessEnv | undefined;
  const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: any, options: any) => {
    childEnv = options.env;
    return originalSpawn(args, options);
  }) as typeof Bun.spawnSync);
  try {
    const result = await simWorldScenarios[0].run({
      universeRoot: root,
      readProduct: (path: string) => readFileSync(path, 'utf8'),
      recorder: { event: () => {} },
    } as any);
    expect(result.ok).toBe(true);
    expect(childEnv?.ELANOUS_STATE_DIR).toBe(root);
    expect(childEnv?.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
  } finally {
    spy.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    rmSync(root, { recursive: true, force: true });
  }
});
