// The real desktop bundle, resolver and first-run practice wiring on two isolated classroom layouts.
import { strict as assert } from 'node:assert';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { buildDesktopMain } from '../../../../apps/desktop/scripts/build-main.js';
import { desktopPracticeFor, firstRunCodeRedeem } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { disconnectPractice, practiceStatus } from '../../../../apps/desktop/src/credit-redeem/codex-practice.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { resolveStudioMcpServer } from '../../../kit/studio-mcp/locate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-INSTALLER-STUDIO-MCP-BUNDLE',
  title: 'Packaged studio MCP practice connection on Windows and macOS',
  async run(ctx) {
    const builder = createRequire(import.meta.url)('../../../../apps/desktop/electron-builder.config.cjs');
    const resource = builder.extraResources.find((r: {from: string; to: string; filter?: string[]}) =>
      r.from === 'dist/studio-mcp' && r.to === 'studio-mcp' && r.filter?.includes('entry.cjs'));
    assert.ok(resource);
    await buildDesktopMain(join(ctx.universeRoot, 'dist'));
    const code = 'ELN-AAAA-BBBB';
    const until = new Date(Date.now() + 3_600_000).toISOString();
    for (const platform of ['win32', 'darwin'] as const) {
      const root = join(ctx.universeRoot, platform);
      const resources = join(root, platform === 'win32' ? 'Elanous/resources' : 'Elanous.app/Contents/Resources');
      const command = join(root, platform === 'win32' ? 'Elanous/Elanous.exe' : 'Elanous.app/Contents/MacOS/Elanous');
      const entry = join(resources, 'studio-mcp/entry.cjs');
      const checkPackage = () => builder.afterPack({
        electronPlatformName: platform, arch: platform === 'win32' ? 1 : 3,
        appOutDir: platform === 'win32' ? join(root, 'Elanous') : root,
        packager: { appInfo: { productFilename: 'Elanous' }, platformSpecificBuildOptions: { identity: 'sim' } },
      });
      const expectedError = (e: unknown) => e instanceof Error && e.message.includes(entry);
      assert.throws(checkPackage, expectedError);
      mkdirSync(join(resources, resource.to), { recursive: true });
      writeFileSync(entry, '');
      assert.throws(checkPackage, expectedError);
      assert.deepEqual(resolveStudioMcpServer({ execPath: command, resourcesPath: resources }), { missing: entry });
      copyFileSync(join(ctx.universeRoot, resource.from, 'entry.cjs'), join(resources, resource.to, 'entry.cjs'));
      assert.deepEqual(resolveStudioMcpServer({ execPath: command, resourcesPath: resources }), { command, entry });
      const missing = join(root, 'missing/resources/studio-mcp/entry.cjs');
      assert.deepEqual(resolveStudioMcpServer({ execPath: command, resourcesPath: join(root, 'missing/resources') }), { missing });
      const repo = join(root, 'repo');
      const devEntry = join(repo, 'apps/desktop/src/studio-mcp/entry.ts');
      const bun = join(root, 'bun');
      mkdirSync(join(repo, 'apps/desktop/src/studio-mcp'), { recursive: true });
      writeFileSync(devEntry, ''); writeFileSync(bun, '');
      assert.deepEqual(resolveStudioMcpServer({ execPath: command, repoRoot: repo, bunPath: bun }), { command: bun, entry: devEntry });
      const home = join(root, 'student');
      const codexHome = join(home, '.codex');
      mkdirSync(codexHome, { recursive: true });
      const original = 'model = "their-model"\r\n';
      writeFileSync(join(codexHome, 'config.toml'), original);
      const codex = { home, platform, env: { CODEX_HOME: codexHome }, protect: () => {} };
      const fetch = async (url: string | URL | Request): Promise<Response> => String(url).endsWith('/v1/grant/redeem') ? Response.json({
        seat: 'seat_llm', grant: 'g_llm', token: 'egs_' + 'T'.repeat(40), badge: { from: 'Class credit', jobs: ['llm-key'], left: '$2.00', until },
        benefit: { kind: 'provider-credential', name: 'Class credit', until }, llm: { provider: 'openrouter-relay', apiBase: 'https://relay.test/llm/openai/v1', providerId: 'elanous-class-relay', profile: 'elanous-class', envKey: 'ELANOUS_CLASS_TOKEN', model: 'vendor/text-sim', wireApi: 'responses', key: 'egs_' + 'T'.repeat(40), limit: '$2.00', expiresAt: until, via: 'relay' },
      }) : Response.json({ released: true });
      const located = resolveStudioMcpServer({ execPath: command, resourcesPath: resources });
      const practice = desktopPracticeFor({ located, codex, fetch })!;
      const userDataDir = join(root, 'userData');
      const options = (relay: string | null) => ({ userDataDir, install: 'install-0000', relay, locale: 'en' as const, ctx: { codex }, fetch });
      const result = await firstRunCodeRedeem(options, 'https://relay.test', practice)(code);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual((result as { practice?: { code: string } }).practice?.code, code);
      const config = readFileSync(join(codexHome, 'config.toml'), 'utf8');
      assert.ok(config.includes('[mcp_servers.elanous-studio]'));
      assert.ok(config.includes(JSON.stringify(command)) && config.includes(JSON.stringify(entry)));
      assert.ok(config.includes('ELECTRON_RUN_AS_NODE') && config.includes(JSON.stringify(seatsFile(userDataDir))));
      const deps = practice.depsFor(seatsFile(userDataDir));
      assert.equal((await practiceStatus(code, deps)).tool3d, true);
      assert.equal((await disconnectPractice(code, deps)).ok, true);
      assert.equal(readFileSync(join(codexHome, 'config.toml'), 'utf8'), original);
      ctx.recorder.event('classroom.studio', { platform, c1: 'green', e1: 'green', u1: 'green' });
    }
    // Check native Windows path semantics even when the simulation host is Unix.
    assert.deepEqual(resolveStudioMcpServer({ execPath: 'C:\\Elanous\\Elanous.exe', resourcesPath: 'C:\\Elanous\\resources', exists: () => true }),
      { command: 'C:\\Elanous\\Elanous.exe', entry: 'C:\\Elanous\\resources\\studio-mcp\\entry.cjs' });
    return { ok: true };
  },
}];
