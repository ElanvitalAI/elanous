import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertInstalledGraphProvider, installPlugin, removePlugin } from '../plugins/install/plugin-install.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const graph = `graph_id: fixture-echo\nversion: 1\nentry_node: echo\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: echo, kind: capability, recipe: none, requires: fixture.echo@1, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: echo, on: outcome, map: { ok: done, failed: failed } }\n`;

test('installed manifest factory binds exact id@version through graph run and refuses source, version drift, and revocation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-provider-install-'));
  const stateRoot = join(root, 'state');
  const source = join(root, 'source');
  const sourceGraph = join(source, 'graphs', 'echo.yaml');
  const manifestPath = join(source, 'plugin.json');
  const manifest = (version: string) => ({ id: 'fixture-provider', name: 'fixture-provider', version,
    main: './plugin.ts', extensions: { 'ai.elanous': { capabilities: ['fixture'],
      graphs: ['./graphs/echo.yaml'], graphProviders: { './graphs/echo.yaml': {
        module: 'src/graph-runner/fixtures/installed-provider.ts', factory: 'createInstalledProviderRegistry',
      } }, graphManifests: { 'fixture-echo': { purpose: 'isolated provider install',
        allow: { recipes: [], capabilities: ['fixture'] }, hitl: [] } },
    } } });
  const run = async (file: string) => simCli(['graph', 'run', file, '--json', '--input', '{}'], {
    allowPaths: [['graph', 'run']], stateRoot, cwd: root,
  });
  try {
    mkdirSync(join(source, 'graphs'), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(manifest('1.0.0')));
    writeFileSync(join(source, 'plugin.ts'), 'export default {}');
    writeFileSync(sourceGraph, graph);

    const absent = await run(sourceGraph);
    expect(absent.exitCode).not.toBe(0);
    expect(JSON.parse(absent.stderr)).toMatchObject({ ok: false, reason: 'not-installed', plugin: 'fixture-provider', version: '1.0.0' });

    const installed = await installPlugin(source, { root: stateRoot, yes: true });
    const installedGraph = join(installed.path, 'graphs', 'echo.yaml');
    const success = await run(installedGraph);
    expect(success.exitCode).toBe(0);
    expect(JSON.parse(success.stdout)).toMatchObject({ status: 'done' });
    expect(JSON.parse(success.stdout).nodes.find((node: { nodeId: string }) => node.nodeId === 'echo').output).toContain('installed');

    const ledgerPath = join(stateRoot, 'plugins', 'installed.json');
    const committedLedger = readFileSync(ledgerPath, 'utf8');
    writeFileSync(ledgerPath, '[]');
    const unrecorded = await run(installedGraph);
    expect(JSON.parse(unrecorded.stderr)).toMatchObject({ reason: 'not-installed', installedVersions: [] });
    writeFileSync(ledgerPath, committedLedger);

    const sourceCopy = await run(sourceGraph);
    expect(JSON.parse(sourceCopy.stderr)).toMatchObject({ reason: 'path-mismatch', installedVersions: ['1.0.0'] });
    // A tampered installed manifest must not borrow another version's ledger entry.
    const installedManifest = join(installed.path, 'plugin.json');
    writeFileSync(installedManifest, JSON.stringify({ ...manifest('1.0.0'), id: '', name: '' }));
    expect(() => assertInstalledGraphProvider(installedGraph, installed.path, stateRoot)).toThrow();
    writeFileSync(installedManifest, JSON.stringify(manifest('2.0.0')));
    const tampered = await run(installedGraph);
    expect(tampered.exitCode).not.toBe(0);
    expect(JSON.parse(tampered.stderr)).toMatchObject({ reason: 'version-mismatch', version: '2.0.0', installedVersions: ['1.0.0'] });
    writeFileSync(installedManifest, JSON.stringify(manifest('1.0.0')));
    writeFileSync(manifestPath, JSON.stringify(manifest('2.0.0')));
    const changed = await run(sourceGraph);
    expect(JSON.parse(changed.stderr)).toMatchObject({ reason: 'version-mismatch', version: '2.0.0', installedVersions: ['1.0.0'] });
    console.log('graph-provider-install-receipts', JSON.stringify({
      installed: { exitCode: success.exitCode, status: JSON.parse(success.stdout).status,
        plugin: 'fixture-provider', version: '1.0.0', output: JSON.parse(success.stdout).nodes.find((node: { nodeId: string }) => node.nodeId === 'echo').output },
      notInstalled: { exitCode: absent.exitCode, receipt: JSON.parse(absent.stderr) },
      versionMismatch: { exitCode: tampered.exitCode, receipt: JSON.parse(tampered.stderr) },
    }));

    expect(removePlugin('fixture-provider', stateRoot)).toBe(1);
    writeFileSync(manifestPath, JSON.stringify(manifest('1.0.0')));
    const revoked = await run(sourceGraph);
    expect(JSON.parse(revoked.stderr)).toMatchObject({ reason: 'not-installed', installedVersions: [] });

    const plain = join(root, 'plain.yaml');
    writeFileSync(plain, `graph_id: plain\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n`);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const defaultEntry = await run(plain);
    expect(defaultEntry.exitCode).toBe(0);
    expect(JSON.parse(defaultEntry.stdout)).toMatchObject({ status: 'done' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
