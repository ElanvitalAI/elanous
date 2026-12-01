import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertInstalledGraphProvider, evaluateInstalledGraphProvider, evaluateInstalledGraphProviderRequest,
  GraphProviderInstallError, installPlugin, removePlugin,
} from '../plugins/install/plugin-install.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const graph = `graph_id: fixture-echo\nversion: 1\nentry_node: echo\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: echo, kind: capability, recipe: none, requires: fixture.echo@1, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: echo, on: outcome, map: { ok: done, failed: failed } }\n`;

const manifestFor = (id: string, version: string) => ({
  id, name: id, version, main: './plugin.ts',
  extensions: {
    'ai.elanous': {
      capabilities: ['fixture'],
      graphs: ['./graphs/echo.yaml'],
      graphProviders: {
        './graphs/echo.yaml': {
          module: 'src/graph-runner/fixtures/installed-provider.ts',
          factory: 'createInstalledProviderRegistry',
        },
      },
      graphManifests: {
        'fixture-echo': {
          purpose: 'isolated provider install',
          allow: { recipes: [], capabilities: ['fixture'] },
          hitl: [],
        },
      },
    },
  },
});

test('installed manifest factory binds exact id@version through graph run and refuses source, version drift, and revocation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-provider-install-'));
  const stateRoot = join(root, 'state');
  const source = join(root, 'source');
  const sourceGraph = join(source, 'graphs', 'echo.yaml');
  const manifestPath = join(source, 'plugin.json');
  const run = async (file: string) => simCli(['graph', 'run', file, '--json', '--input', '{}'], {
    allowPaths: [['graph', 'run']], stateRoot, cwd: root,
  });
  try {
    mkdirSync(join(source, 'graphs'), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(manifestFor('fixture-provider', '1.0.0')));
    writeFileSync(join(source, 'plugin.ts'), 'export default {}');
    writeFileSync(sourceGraph, graph);

    const absent = await run(sourceGraph);
    expect(absent.exitCode).not.toBe(0);
    expect(absent.stdout).toBe('');
    expect(JSON.parse(absent.stderr)).toEqual({
      ok: false, reason: 'not-installed', plugin: 'fixture-provider', version: '1.0.0', installedVersions: [], capabilityBound: false,
    });

    const installed = await installPlugin(source, { root: stateRoot, yes: true });
    const installedGraph = join(installed.path, 'graphs', 'echo.yaml');
    const boundReceipt = assertInstalledGraphProvider(installedGraph, installed.path, stateRoot);
    expect(boundReceipt).toEqual({
      ok: true, reason: 'bound', plugin: 'fixture-provider', version: '1.0.0', installedVersions: ['1.0.0'], capabilityBound: true,
    });

    const success = await run(installedGraph);
    expect(success.exitCode).toBe(0);
    expect(JSON.parse(success.stdout)).toMatchObject({ status: 'done' });
    expect(JSON.parse(success.stdout).nodes.find((node: { nodeId: string }) => node.nodeId === 'echo').output).toContain('installed');

    const ledgerPath = join(stateRoot, 'plugins', 'installed.json');
    const committedLedger = readFileSync(ledgerPath, 'utf8');
    writeFileSync(ledgerPath, '[]');
    const unrecorded = await run(installedGraph);
    expect(unrecorded.exitCode).not.toBe(0);
    expect(unrecorded.stdout).toBe('');
    expect(JSON.parse(unrecorded.stderr)).toMatchObject({ ok: false, reason: 'not-installed', installedVersions: [], capabilityBound: false });
    writeFileSync(ledgerPath, committedLedger);

    const sourceCopy = await run(sourceGraph);
    expect(sourceCopy.exitCode).not.toBe(0);
    expect(sourceCopy.stdout).toBe('');
    expect(JSON.parse(sourceCopy.stderr)).toMatchObject({ ok: false, reason: 'path-mismatch', installedVersions: ['1.0.0'], capabilityBound: false });

    // A tampered installed manifest must not borrow another version's ledger entry and yields a structured receipt.
    const installedManifest = join(installed.path, 'plugin.json');
    writeFileSync(installedManifest, JSON.stringify({ ...manifestFor('fixture-provider', '1.0.0'), id: '', name: '' }));
    let invalidReceipt: unknown = null;
    try { assertInstalledGraphProvider(installedGraph, installed.path, stateRoot); } catch (e) {
      if (e instanceof GraphProviderInstallError) invalidReceipt = e.receipt;
    }
    expect(invalidReceipt).toMatchObject({ ok: false, reason: 'invalid-manifest', capabilityBound: false });

    writeFileSync(installedManifest, JSON.stringify(manifestFor('fixture-provider', '2.0.0')));
    const tampered = await run(installedGraph);
    expect(tampered.exitCode).not.toBe(0);
    expect(tampered.stdout).toBe('');
    expect(JSON.parse(tampered.stderr)).toMatchObject({
      ok: false, reason: 'version-mismatch', plugin: 'fixture-provider', version: '2.0.0', installedVersions: ['1.0.0'], capabilityBound: false,
    });
    writeFileSync(installedManifest, JSON.stringify(manifestFor('fixture-provider', '1.0.0')));
    writeFileSync(manifestPath, JSON.stringify(manifestFor('fixture-provider', '2.0.0')));
    const changed = await run(sourceGraph);
    expect(changed.exitCode).not.toBe(0);
    expect(changed.stdout).toBe('');
    expect(JSON.parse(changed.stderr)).toMatchObject({
      ok: false, reason: 'version-mismatch', plugin: 'fixture-provider', version: '2.0.0', installedVersions: ['1.0.0'], capabilityBound: false,
    });

    console.log('graph-provider-install-receipts', JSON.stringify({
      installed: {
        exitCode: success.exitCode,
        status: JSON.parse(success.stdout).status,
        receipt: boundReceipt,
        output: JSON.parse(success.stdout).nodes.find((node: { nodeId: string }) => node.nodeId === 'echo').output,
      },
      notInstalled: { exitCode: absent.exitCode, receipt: JSON.parse(absent.stderr) },
      unrecorded: { exitCode: unrecorded.exitCode, receipt: JSON.parse(unrecorded.stderr) },
      pathMismatch: { exitCode: sourceCopy.exitCode, receipt: JSON.parse(sourceCopy.stderr) },
      invalidManifest: { receipt: invalidReceipt },
      versionMismatchInstalled: { exitCode: tampered.exitCode, receipt: JSON.parse(tampered.stderr) },
      versionMismatchSource: { exitCode: changed.exitCode, receipt: JSON.parse(changed.stderr) },
    }));

    expect(removePlugin('fixture-provider', stateRoot)).toBe(1);
    writeFileSync(manifestPath, JSON.stringify(manifestFor('fixture-provider', '1.0.0')));
    const revoked = await run(sourceGraph);
    expect(revoked.exitCode).not.toBe(0);
    expect(revoked.stdout).toBe('');
    expect(JSON.parse(revoked.stderr)).toMatchObject({ ok: false, reason: 'not-installed', installedVersions: [], capabilityBound: false });

    const plain = join(root, 'plain.yaml');
    writeFileSync(plain, `graph_id: plain\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n`);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const defaultEntry = await run(plain);
    expect(defaultEntry.exitCode).toBe(0);
    expect(JSON.parse(defaultEntry.stdout)).toMatchObject({ status: 'done' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('per-request provider binding matrix: exact installed id@version binds; uninstalled id and version drift return refusal receipts with capabilityBound=false', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-provider-matrix-'));
  const stateRoot = join(root, 'state');
  const source = join(root, 'source-installed');
  const uninstalledSource = join(root, 'source-uninstalled');
  const sourceGraph = join(source, 'graphs', 'echo.yaml');
  const uninstalledGraph = join(uninstalledSource, 'graphs', 'echo.yaml');
  const run = async (file: string) => simCli(['graph', 'run', file, '--json', '--input', '{}'], {
    allowPaths: [['graph', 'run']], stateRoot, cwd: root,
  });
  try {
    mkdirSync(join(source, 'graphs'), { recursive: true });
    writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifestFor('fixture-provider', '1.0.0')));
    writeFileSync(join(source, 'plugin.ts'), 'export default {}');
    writeFileSync(sourceGraph, graph);

    mkdirSync(join(uninstalledSource, 'graphs'), { recursive: true });
    writeFileSync(join(uninstalledSource, 'plugin.json'), JSON.stringify(manifestFor('uninstalled-provider', '1.0.0')));
    writeFileSync(join(uninstalledSource, 'plugin.ts'), 'export default {}');
    writeFileSync(uninstalledGraph, graph);

    const installed = await installPlugin(source, { root: stateRoot, yes: true });
    const installedGraph = join(installed.path, 'graphs', 'echo.yaml');

    // (1) Exact installed id@version → bound + graph capability executes
    const rExact = evaluateInstalledGraphProviderRequest('fixture-provider', '1.0.0', installedGraph, installed.path, stateRoot);
    expect(rExact).toEqual({
      ok: true, reason: 'bound', plugin: 'fixture-provider', version: '1.0.0', installedVersions: ['1.0.0'], capabilityBound: true,
    });
    const exactRun = await run(installedGraph);
    expect(exactRun.exitCode).toBe(0);
    expect(JSON.parse(exactRun.stdout).status).toBe('done');

    // (2) Failure path 1: uninstalled id → refusal receipt (not-installed, capabilityBound=false) + no binding on run
    const rUninstalled = evaluateInstalledGraphProviderRequest('uninstalled-provider', '1.0.0', uninstalledGraph, uninstalledSource, stateRoot);
    expect(rUninstalled).toEqual({
      ok: false, reason: 'not-installed', plugin: 'uninstalled-provider', version: '1.0.0', installedVersions: [], capabilityBound: false,
    });
    const uninstalledRun = await run(uninstalledGraph);
    expect(uninstalledRun.exitCode).not.toBe(0);
    expect(uninstalledRun.stdout).toBe('');
    expect(JSON.parse(uninstalledRun.stderr)).toEqual(rUninstalled);

    // (3) Failure path 2: installed id with different version → refusal receipt (version-mismatch, capabilityBound=false)
    const rWrongVer = evaluateInstalledGraphProviderRequest('fixture-provider', '2.1.0', installedGraph, installed.path, stateRoot);
    expect(rWrongVer).toEqual({
      ok: false, reason: 'version-mismatch', plugin: 'fixture-provider', version: '2.1.0', installedVersions: ['1.0.0'], capabilityBound: false,
    });

    // (4) Source copy with matching id@version outside installed root → refusal receipt (path-mismatch, capabilityBound=false)
    const rPath = evaluateInstalledGraphProvider(sourceGraph, source, stateRoot);
    expect(rPath).toEqual({
      ok: false, reason: 'path-mismatch', plugin: 'fixture-provider', version: '1.0.0', installedVersions: ['1.0.0'], capabilityBound: false,
    });

    console.log('graph-provider-matrix-receipts', JSON.stringify({
      exact: rExact,
      uninstalled: rUninstalled,
      wrongVersion: rWrongVer,
      sourcePathMismatch: rPath,
    }));

    // Per-request evidence: one GRAPH-PROVIDER line per injected request, then the bound capability set.
    const injected = [
      { request: 'fixture-provider@1.0.0', receipt: rExact },
      { request: 'uninstalled-provider@1.0.0', receipt: rUninstalled },
      { request: 'fixture-provider@2.1.0', receipt: rWrongVer },
    ];
    const capabilitySet = new Set<string>();
    for (const { request, receipt } of injected) {
      if (receipt.capabilityBound === true) capabilitySet.add(`${receipt.plugin}@${receipt.version}`);
      console.log(`GRAPH-PROVIDER ${JSON.stringify({
        request,
        installed: receipt.installedVersions,
        bound: receipt.capabilityBound === true,
        receipt: { status: receipt.ok ? 'bound' : 'refused', reason: receipt.reason, plugin: receipt.plugin, version: receipt.version },
      })}`);
    }
    expect(injected.map(({ request, receipt }) => [request, receipt.capabilityBound, receipt.ok, receipt.reason])).toEqual([
      ['fixture-provider@1.0.0', true, true, 'bound'],
      ['uninstalled-provider@1.0.0', false, false, 'not-installed'],
      ['fixture-provider@2.1.0', false, false, 'version-mismatch'],
    ]);
    expect(rUninstalled.installedVersions).toEqual([]);
    expect(rWrongVer.installedVersions).toEqual(['1.0.0']);
    expect([...capabilitySet]).toEqual(['fixture-provider@1.0.0']);
    console.log(`GRAPH-PROVIDER-CAPABILITIES ${JSON.stringify([...capabilitySet])}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
