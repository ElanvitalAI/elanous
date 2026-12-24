import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkShippedGraphs, discoverWeaveGraphs, simWorldScenarios } from './WEAVE-SHIPPED-ALL-INSTALL.js';
import type { SimWorldScenarioContext } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

test('all shipped Weave graphs install through the graph/WEAVE-SHIPPED-ALL-INSTALL scene', async () => {
  const root = mkdtempSync(join(repo, 'weave-install-scene-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(readFileSync(join(repo, 'src/ux-sim/worlds/packs/graph/WEAVE-SHIPPED-ALL-INSTALL.yaml'), 'utf8')).toContain('id: WEAVE-SHIPPED-ALL-INSTALL');
    expect(JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/graph/WEAVE-SHIPPED-ALL-INSTALL.json'), 'utf8')).entries['graph/WEAVE-SHIPPED-ALL-INSTALL'].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('discovery includes new plugin graphs and fails closed for empty or unreadable trees', async () => {
  const root = mkdtempSync(join(repo, 'weave-discovery-scene-'));
  try {
    mkdirSync(join(root, 'plugins', 'new-plugin', 'graph'), { recursive: true });
    mkdirSync(join(root, 'graphs'));
    expect(() => discoverWeaveGraphs(root)).toThrow('No shipped Weave graphs found');
    const file = join(root, 'plugins', 'new-plugin', 'graph', 'new.yaml');
    writeFileSync(file, 'apiVersion: elanous.dev/graph/v2\n');
    expect(discoverWeaveGraphs(root)).toEqual([file]);
    await expect(checkShippedGraphs(root, join(root, 'state'))).rejects.toThrow('new.yaml');
    rmSync(join(root, 'plugins'), { recursive: true });
    expect(() => discoverWeaveGraphs(root)).toThrow();
    mkdirSync(join(root, 'plugins'));
    cpSync(join(repo, 'plugins/weave-md-outputs'), join(root, 'plugins/new-plugin'), { recursive: true });
    const result = await checkShippedGraphs(root, join(root, 'state'));
    expect(result).toEqual({ graphs: 1, plugins: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
