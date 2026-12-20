import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { buildAtelierMain } from '../../../../apps/desktop/scripts/build-atelier.js';
import { createClassCodeSession } from '../../../../apps/desktop/src/atelier-app/first-run.js';
import { codexConfigPath, type CodexSetupDeps } from '../../../kit/compute-grant/codex-setup.js';
import { codexStatus } from '../../../kit/studio-mcp/connect.js';
import { createStudioMcpPort } from '../../../kit/studio-mcp/desktop-port.js';
import { resolveStudioMcpServer } from '../../../kit/studio-mcp/locate.js';
import type { SimWorldScenario } from '../types.js';

const studioDir = 'studio-mcp';

type ResourceEntry = { from?: string; to?: string; filter?: string[] };

type Resources = { extraResources?: ResourceEntry[] };
export type InstallerResources = Resources & { win?: Resources; mac?: Resources };

function isStudioMcp(item: ResourceEntry) {
  return item.from === `dist/${studioDir}` && item.to === studioDir && item.filter?.includes('entry.cjs');
}

export function assertStudioMcpResources(config: InstallerResources) {
  for (const platform of ['win', 'mac'] as const) {
    // app-builder-lib/out/fileMatcher.js getFileMatchers: addPatterns(config[name]); addPatterns(options.customBuildOptions[name]);
    const shipped = [...(config.extraResources ?? []), ...(config[platform]?.extraResources ?? [])];
    assert.ok(shipped.some(isStudioMcp), `${platform} must ship dist/studio-mcp → studio-mcp/entry.cjs`);
  }
}

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const desktopDir = join(repoRoot, 'apps', 'desktop');
const require = createRequire(import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-INSTALLER-STUDIO-MCP',
  title: 'Atelier installer ships elanous-studio entry.cjs, locates and connects as owner atelier, serves gen3d and image, and restores config byte-for-byte',
  async run(ctx) {
    // Verify electron-builder.atelier.cjs ships dist/studio-mcp/entry.cjs -> resources/studio-mcp/entry.cjs from atelier-product.yaml for win & mac.
    const policy = parse(readFileSync(join(repoRoot, 'graphs', 'policies', 'atelier-product.yaml'), 'utf8')) as {
      packaging?: { extra_resources?: ResourceEntry[] };
    };
    const policyResource = policy.packaging?.extra_resources?.find(isStudioMcp);
    assert.ok(policyResource, 'atelier-product.yaml packaging.extra_resources must declare dist/studio-mcp/entry.cjs');

    const builderConfigPath = join(desktopDir, 'electron-builder.atelier.cjs');
    delete require.cache[require.resolve(builderConfigPath)];
    const loadBuilderConfig = require(builderConfigPath) as () => InstallerResources & { productName: string };
    const builderConfig = loadBuilderConfig();
    assert.deepEqual(builderConfig.extraResources, policy.packaging?.extra_resources, 'configureAtelier extraResources must come from atelier-product.yaml');
    assertStudioMcpResources(builderConfig);

    const other = { from: 'vendor/other', to: 'other' };
    const win = { extraResources: [other] };
    assertStudioMcpResources({ extraResources: [policyResource], win });
    assert.throws(() => assertStudioMcpResources({ extraResources: [], win }), /win must ship/);
    assert.throws(() => assertStudioMcpResources({ win: { extraResources: [policyResource] } }), /mac must ship/);

    const nodeExec = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
    const sandbox = mkdtempSync(join(ctx.universeRoot, 'atelier-studio-mcp-proof-'));
    try {
      // Stage the actual Atelier build through the builder mapping, then locate independently.
      const resource = builderConfig.extraResources?.find(isStudioMcp);
      assert.ok(resource?.from && resource.to);
      await buildAtelierMain(join(sandbox, 'dist'));
      const resourcesPath = join(sandbox, 'Atelier', 'resources');
      const target = join(resourcesPath, resource.to);
      mkdirSync(target, { recursive: true });
      copyFileSync(join(sandbox, resource.from, 'entry.cjs'), join(target, 'entry.cjs'));
      const shippedEntry = join(resourcesPath, 'studio-mcp', 'entry.cjs');
      assert.ok(existsSync(shippedEntry), `expected built bundle at ${shippedEntry}`);

      const located = resolveStudioMcpServer({ execPath: nodeExec, resourcesPath });
      assert.deepEqual(located, { command: nodeExec, entry: shippedEntry });
      if ('missing' in located) throw new Error('expected packaged studio-mcp server');

      const home = join(sandbox, 'home');
      const userData = join(sandbox, 'userData');
      const codexHome = join(home, '.codex');
      mkdirSync(userData, { recursive: true });
      mkdirSync(codexHome, { recursive: true });
      const originalConfig = Buffer.from(`# 누리온 ${ctx.seed}\r\n\r\n[mcp_servers.existing]\r\ncommand = "/bin/true"\r\n`);
      const configPath = codexConfigPath(home, { CODEX_HOME: codexHome });
      writeFileSync(configPath, originalConfig);

      const codes = createClassCodeSession({ userData, home, locale: 'ko' });
      mkdirSync(dirname(codes.seatsPath), { recursive: true });
      writeFileSync(codes.seatsPath, JSON.stringify({ seats: [], pending: [] }));

      const codex: CodexSetupDeps = {
        home,
        platform: process.platform,
        env: { CODEX_HOME: codexHome },
        protect: () => {},
      };

      const port = createStudioMcpPort('atelier', { located, codex, seatsPath: codes.seatsPath });
      assert.equal(await port.registered(), false);
      assert.deepEqual(await port.status(), { state: 'disconnected' });

      // Connect as owner 'atelier' -> config.toml gets [mcp_servers.elanous-studio] with entry.cjs, Atelier seatsPath, and ELECTRON_RUN_AS_NODE.
      const connected = await port.connect();
      assert.deepEqual(connected, { ok: true });
      assert.equal(await port.registered(), true);
      assert.deepEqual(await port.status(), { state: 'connected' });

      const statusAfter = await codexStatus({ kitDeps: codex });
      assert.equal(statusAfter.status, 'connected');
      if (statusAfter.status === 'connected') assert.deepEqual(statusAfter.owners, ['atelier']);

      const afterConnect = readFileSync(configPath, 'utf8');
      const parsed = Bun.TOML.parse(afterConnect) as {
        mcp_servers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
      };
      const server = parsed.mcp_servers?.['elanous-studio'];
      assert.ok(server, 'missing server table in config.toml');
      assert.ok(typeof server.command === 'string' && Array.isArray(server.args), 'invalid Studio launch command in config.toml');
      assert.equal(server.command, nodeExec, 'missing execPath command in config.toml');
      assert.deepEqual(server.args, [shippedEntry, '--seats', codes.seatsPath], 'missing bundled entry + Atelier --seats args in config.toml');
      assert.equal(server.env?.ELECTRON_RUN_AS_NODE, '1', 'missing ELECTRON_RUN_AS_NODE in config.toml');

      // Spawn the actual bundled entry.cjs -> initialize -> tools/list (gen3d & image) -> tools/call gen3d (seat runner active -> no-credit).
      const photo = join(sandbox, 'photo.png');
      writeFileSync(photo, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const rpcInput = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'gen3d', arguments: { image_path: photo } } },
      ].map((msg) => JSON.stringify(msg)).join('\n') + '\n';
      const rpcOut = execFileSync(server.command, server.args, {
        input: rpcInput,
        encoding: 'utf8',
        env: { ...process.env, ...server.env, CODEX_HOME: codexHome },
      });
      const responses = rpcOut
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { id: number; result?: Record<string, unknown> });
      assert.deepEqual(responses.map((r) => r.id), [1, 2, 3]);
      assert.equal(responses[0]!.result?.protocolVersion, '2024-11-05');
      assert.ok(Object.hasOwn(responses[0]!.result?.capabilities ?? {}, 'tools'), 'installed Studio must advertise tools');
      assert.equal((responses[0]!.result?.serverInfo as { name: string }).name, 'elanous-studio');
      const toolNames = (responses[1]!.result?.tools as Array<{ name: string }>).map((t) => t.name);
      assert.ok(toolNames.includes('gen3d'), `expected gen3d in tools/list, got ${JSON.stringify(toolNames)}`);
      assert.ok(toolNames.includes('image'), `expected image in tools/list, got ${JSON.stringify(toolNames)}`);
      assert.equal((responses[2]!.result?.structuredContent as { code: string }).code, 'no-credit');

      // Disconnect -> config.toml restored byte-for-byte & registered becomes false.
      await port.disconnect();
      assert.equal(await port.registered(), false);
      assert.deepEqual(await port.status(), { state: 'disconnected' });
      assert.equal(readFileSync(configPath).equals(originalConfig), true, 'config.toml must be restored byte-for-byte');

      // Clean profile (absent config.toml): connect creates it, disconnect removes it again.
      const cleanCodexHome = join(sandbox, 'clean-codex');
      mkdirSync(cleanCodexHome, { recursive: true });
      const cleanCodex: CodexSetupDeps = { home, platform: process.platform, env: { CODEX_HOME: cleanCodexHome }, protect: () => {} };
      const cleanConfigPath = codexConfigPath(home, cleanCodex.env);
      const cleanPort = createStudioMcpPort('atelier', { located, codex: cleanCodex, seatsPath: codes.seatsPath });
      assert.equal(existsSync(cleanConfigPath), false);
      assert.deepEqual(await cleanPort.connect(), { ok: true });
      assert.equal(existsSync(cleanConfigPath), true);
      await cleanPort.disconnect();
      assert.equal(existsSync(cleanConfigPath), false);

      // Installed Windows & macOS Atelier layouts resolve cleanly; missing resources reports one-line path.
      const appName = builderConfig.productName;
      const emptyResources = join(sandbox, 'missing-resources');
      const missingRes = resolveStudioMcpServer({ execPath: nodeExec, resourcesPath: emptyResources });
      assert.deepEqual(missingRes, { missing: join(emptyResources, studioDir, 'entry.cjs') });
      if (!('missing' in missingRes)) throw new Error('expected missing result');
      assert.equal(missingRes.missing.includes('\n'), false);

      const winExec = `C:\\Users\\student\\AppData\\Local\\Programs\\${appName}\\${appName}.exe`;
      const winRes = `C:\\Users\\student\\AppData\\Local\\Programs\\${appName}\\resources`;
      const winEntry = `${winRes}\\${studioDir}\\entry.cjs`;
      assert.deepEqual(
        resolveStudioMcpServer({ execPath: winExec, resourcesPath: winRes, exists: (p) => p === winEntry }),
        { command: winExec, entry: winEntry },
      );

      const macExec = `/Applications/${appName}.app/Contents/MacOS/${appName}`;
      const macRes = `/Applications/${appName}.app/Contents/Resources`;
      const macEntry = `${macRes}/${studioDir}/entry.cjs`;
      assert.deepEqual(
        resolveStudioMcpServer({ execPath: macExec, resourcesPath: macRes, exists: (p) => p === macEntry }),
        { command: macExec, entry: macEntry },
      );

      ctx.recorder.event('desktop.atelier-installer-studio-mcp.proof', {
        serverKey: 'elanous-studio',
        owner: 'atelier',
        tools: toolNames,
        missingPath: missingRes.missing,
        restoredExact: true,
      });
      return { ok: true };
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  },
}];
