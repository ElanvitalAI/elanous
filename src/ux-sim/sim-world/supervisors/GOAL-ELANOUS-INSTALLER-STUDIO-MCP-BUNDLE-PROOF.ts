import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudioMcpBundle } from '../../../../apps/desktop/scripts/build-main.js';
import { desktopPracticeFor } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { codexConfigPath, type CodexSetupDeps } from '../../../kit/compute-grant/codex-setup.js';
import { studioServerKey } from '../../../kit/studio-mcp/connect.js';
import { createDesktopStudioMcpPort } from '../../../kit/studio-mcp/desktop-port.js';
import { resolveStudioMcpServer } from '../../../kit/studio-mcp/locate.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const desktopDir = join(repoRoot, 'apps', 'desktop');
const require = createRequire(import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELANOUS-INSTALLER-STUDIO-MCP-BUNDLE-PROOF',
  title: 'Elanous desktop ships elanous-studio entry.cjs, registers in Codex, serves gen3d, and restores config byte-for-byte',
  async run(ctx) {
    // Verify electron-builder extraResources packages dist/studio-mcp/entry.cjs -> resources/studio-mcp/entry.cjs for win & mac.
    const builderConfigPath = join(desktopDir, 'electron-builder.config.cjs');
    delete require.cache[require.resolve(builderConfigPath)];
    const builderConfig = require(builderConfigPath) as {
      extraResources?: Array<{ from?: string; to?: string; filter?: string[] }>;
      win?: { extraResources?: unknown };
      mac?: { extraResources?: unknown };
    };
    const resource = (builderConfig.extraResources ?? []).find(
      (item) => item.from === 'dist/studio-mcp' && item.to === 'studio-mcp' && item.filter?.includes('entry.cjs'),
    );
    assert.ok(resource, 'electron-builder.config.cjs must ship dist/studio-mcp/entry.cjs in extraResources');
    assert.equal(builderConfig.win?.extraResources, undefined, 'win target must inherit top-level extraResources');
    assert.equal(builderConfig.mac?.extraResources, undefined, 'mac target must inherit top-level extraResources');

    const nodeExec = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
    const sandbox = mkdtempSync(join(tmpdir(), 'elanous-studio-mcp-proof-'));
    try {
      // Build the real studio-mcp CJS bundle directly into a simulated packaged resourcesPath/studio-mcp/entry.cjs.
      const resourcesPath = join(sandbox, 'Elanous.app', 'Contents', 'Resources');
      const studioMcpDir = join(resourcesPath, 'studio-mcp');
      mkdirSync(studioMcpDir, { recursive: true });
      await buildStudioMcpBundle(studioMcpDir, desktopDir);
      const shippedEntry = join(studioMcpDir, 'entry.cjs');
      assert.ok(existsSync(shippedEntry), `expected built bundle at ${shippedEntry}`);

      const located = resolveStudioMcpServer({ execPath: nodeExec, resourcesPath });
      assert.deepEqual(located, { command: nodeExec, entry: shippedEntry });
      if ('missing' in located) throw new Error('expected packaged studio-mcp server');

      const home = join(sandbox, 'home');
      const codexHome = join(home, '.codex');
      mkdirSync(codexHome, { recursive: true });
      const originalConfig = 'model = "gpt-5"\n\n[mcp_servers.existing]\ncommand = "/bin/true"\n';
      const configPath = codexConfigPath(home, { CODEX_HOME: codexHome });
      writeFileSync(configPath, originalConfig);

      const seatsPath = seatsFile(join(sandbox, 'userData'));
      mkdirSync(join(sandbox, 'userData', 'compute-grant'), { recursive: true });
      writeFileSync(seatsPath, JSON.stringify({ seats: [], pending: [] }));

      const codex: CodexSetupDeps = {
        home,
        platform: process.platform,
        env: { CODEX_HOME: codexHome },
        protect: () => {},
      };

      // the desktop's real wiring (main.ts → desktopPracticeFor → depsFor(seatsFile(userData))) — not a port built by hand, so
      // the --seats below is what the installed app registers (review r1 core · #46564)
      const practice = desktopPracticeFor({ located, codex });
      assert.ok(practice, 'desktopPracticeFor must wire the located server');
      const port = practice.depsFor(seatsPath).mcp;
      assert.equal(port.installed?.(), true);
      assert.equal(await port.registered(), false);

      // Connect -> config.toml gets [mcp_servers.elanous-studio] with command, bundled entry, --seats, ELECTRON_RUN_AS_NODE.
      const connected = await port.connect();
      assert.deepEqual(connected, { ok: true });
      assert.equal(await port.registered(), true);

      const afterConnect = readFileSync(configPath, 'utf8');
      assert.ok(afterConnect.includes(`[mcp_servers.${studioServerKey}]`), 'missing server table in config.toml');
      assert.ok(afterConnect.includes(`command = ${JSON.stringify(nodeExec)}`), 'missing execPath command in config.toml');
      assert.ok(
        afterConnect.includes(`args = [${JSON.stringify(shippedEntry)}, "--seats", ${JSON.stringify(seatsPath)}]`),
        'missing bundled entry + --seats args in config.toml',
      );
      assert.ok(afterConnect.includes('ELECTRON_RUN_AS_NODE = "1"'), 'missing ELECTRON_RUN_AS_NODE in config.toml');

      // Spawn the actual bundled entry.cjs -> initialize -> tools/list (gen3d) -> tools/call gen3d (seat runner active -> no-credit).
      const photo = join(sandbox, 'photo.png');
      writeFileSync(photo, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const rpcInput = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'gen3d', arguments: { image_path: photo } } },
      ].map((msg) => JSON.stringify(msg)).join('\n') + '\n';
      const rpcOut = execFileSync(located.command, [located.entry, '--seats', seatsPath], {
        input: rpcInput,
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      const responses = rpcOut
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { id: number; result?: Record<string, unknown> });
      assert.deepEqual(responses.map((r) => r.id), [1, 2, 3]);
      assert.equal((responses[0]!.result?.serverInfo as { name: string }).name, studioServerKey);
      const toolNames = (responses[1]!.result?.tools as Array<{ name: string }>).map((t) => t.name);
      assert.ok(toolNames.includes('gen3d'), `expected gen3d in tools/list, got ${JSON.stringify(toolNames)}`);
      assert.equal((responses[2]!.result?.structuredContent as { code: string }).code, 'no-credit');

      // Disconnect -> config.toml restored byte-for-byte & registered becomes false.
      await port.disconnect();
      assert.equal(await port.registered(), false);
      assert.equal(readFileSync(configPath, 'utf8'), originalConfig);

      // U1 clean profile (absent config.toml): connect creates it, disconnect removes it again.
      const cleanCodexHome = join(sandbox, 'clean-codex');
      mkdirSync(cleanCodexHome, { recursive: true });
      const cleanCodex: CodexSetupDeps = { home, platform: process.platform, env: { CODEX_HOME: cleanCodexHome }, protect: () => {} };
      const cleanConfigPath = codexConfigPath(home, cleanCodex.env);
      const cleanPort = createDesktopStudioMcpPort({ located, codex: cleanCodex, seatsPath });
      assert.equal(existsSync(cleanConfigPath), false);
      assert.deepEqual(await cleanPort.connect(), { ok: true });
      assert.equal(existsSync(cleanConfigPath), true);
      await cleanPort.disconnect();
      assert.equal(existsSync(cleanConfigPath), false);

      // E1 edges: missing bundled server reports one-line path; dev checkout, Windows, and macOS layouts all resolve.
      const emptyResources = join(sandbox, 'missing-resources');
      const missingRes = resolveStudioMcpServer({ execPath: nodeExec, resourcesPath: emptyResources });
      assert.deepEqual(missingRes, { missing: join(emptyResources, 'studio-mcp', 'entry.cjs') });
      if (!('missing' in missingRes)) throw new Error('expected missing result');
      assert.equal(missingRes.missing.includes('\n'), false);

      const devLocated = resolveStudioMcpServer({ execPath: nodeExec, repoRoot, bunPath: process.execPath });
      assert.deepEqual(devLocated, {
        command: process.execPath,
        entry: join(repoRoot, 'apps', 'desktop', 'src', 'studio-mcp', 'entry.ts'),
      });

      const winExec = 'C:\\Users\\student\\AppData\\Local\\Programs\\Elanous\\Elanous.exe';
      const winRes = 'C:\\Users\\student\\AppData\\Local\\Programs\\Elanous\\resources';
      const winEntry = 'C:\\Users\\student\\AppData\\Local\\Programs\\Elanous\\resources\\studio-mcp\\entry.cjs';
      assert.deepEqual(
        resolveStudioMcpServer({ execPath: winExec, resourcesPath: winRes, exists: (p) => p === winEntry }),
        { command: winExec, entry: winEntry },
      );

      const macExec = '/Applications/Elanous.app/Contents/MacOS/Elanous';
      const macRes = '/Applications/Elanous.app/Contents/Resources';
      const macEntry = '/Applications/Elanous.app/Contents/Resources/studio-mcp/entry.cjs';
      assert.deepEqual(
        resolveStudioMcpServer({ execPath: macExec, resourcesPath: macRes, exists: (p) => p === macEntry }),
        { command: macExec, entry: macEntry },
      );

      ctx.recorder.event('desktop.studio-mcp-bundle.proof', {
        serverKey: studioServerKey,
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
