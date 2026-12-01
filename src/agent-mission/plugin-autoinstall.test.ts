import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClaudePackageLedger } from '../plugins/adapters/claude-package.js';
import { reconcileHandPlugins, type HandCliRuntime } from './plugin-autoinstall.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makePluginBundle(root: string, name: string, version: string, extraBody = ''): string {
  const dir = join(root, `${name}-${version}`);
  mkdirSync(join(dir, 'hooks'), { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, name, version, description: `bundle ${version}` }, null, 2));
  writeFileSync(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ version, extraBody }));
  return dir;
}

describe('HAND-PLUGIN-AUTOINSTALL', () => {
  test('installs on fresh hand boot, stays idempotent, upgrades on version bump, and writes durable receipts across agy, claude-code, and codex', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-plugin-auto-'));
    dirs.push(root);
    const receiptDir = join(root, 'receipts');
    const v1 = makePluginBundle(root, 'elanous-mail', '1.0.0', 'v1');
    const v2 = makePluginBundle(root, 'elanous-mail', '1.1.0', 'v2');

    const runtimes: readonly HandCliRuntime[] = ['agy', 'claude-code', 'codex'];
    for (const runtime of runtimes) {
      const cliHome = join(root, `home-${runtime}`);
      const seat = `HAND-${runtime.toUpperCase()}`;

      // 1. Fresh boot installs v1.0.0
      const r1 = await reconcileHandPlugins({
        seat,
        runtime,
        cliHome,
        receiptDir,
        sources: [{ kind: 'local', pluginId: 'elanous-mail', version: '1.0.0', sourceDir: v1 }],
        now: () => new Date('2026-12-01T08:00:00.000Z'),
      });
      expect(r1.ok).toBe(true);
      expect(r1.installedCount).toBe(1);
      expect(r1.items[0]?.action).toBe('installed');
      expect(r1.items[0]?.installedVersion).toBe('1.0.0');
      expect(existsSync(join(receiptDir, `hand-plugin-receipt-${seat}-${runtime}.json`))).toBe(true);

      if (runtime === 'claude-code') {
        const ledger = readClaudePackageLedger({ pluginsRoot: join(cliHome, 'plugins') });
        expect(ledger.status).toBe('ok');
        expect(ledger.packages.find((p) => p.plugin === 'elanous-mail')?.revision).toBe('1.0.0');
      }

      // 2. Second boot with identical version -> up-to-date (0 redundant rewrites)
      const r2 = await reconcileHandPlugins({
        seat,
        runtime,
        cliHome,
        receiptDir,
        sources: [{ kind: 'local', pluginId: 'elanous-mail', version: '1.0.0', sourceDir: v1 }],
        now: () => new Date('2026-12-01T08:05:00.000Z'),
      });
      expect(r2.ok).toBe(true);
      expect(r2.upToDateCount).toBe(1);
      expect(r2.items[0]?.action).toBe('up-to-date');

      // 3. Upgrade to v1.1.0
      const r3 = await reconcileHandPlugins({
        seat,
        runtime,
        cliHome,
        receiptDir,
        sources: [{ kind: 'local', pluginId: 'elanous-mail', version: '1.1.0', sourceDir: v2 }],
        now: () => new Date('2026-12-01T08:10:00.000Z'),
      });
      expect(r3.ok).toBe(true);
      expect(r3.upgradedCount).toBe(1);
      expect(r3.items[0]?.action).toBe('upgraded');
      expect(r3.items[0]?.previousVersion).toBe('1.0.0');
      expect(r3.items[0]?.installedVersion).toBe('1.1.0');

      const stored = JSON.parse(readFileSync(join(receiptDir, `hand-plugin-receipt-${seat}-${runtime}.json`), 'utf8')) as {
        items: Array<{ installedVersion: string; action: string }>;
      };
      expect(stored.items[0]?.installedVersion).toBe('1.1.0');
      expect(stored.items[0]?.action).toBe('upgraded');
    }
  });

  test('deploys enterprise space market (ENT-MARKET-SERVE) plugins through the same reconciliation path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-plugin-ent-'));
    dirs.push(root);
    const cliHome = join(root, 'home-claude');
    const entV1 = makePluginBundle(root, 'booth-tools', '0.2.0', 'org-v1');
    const entV2 = makePluginBundle(root, 'booth-tools', '0.3.0', 'org-v2');
    let fetches = 0;

    const r1 = await reconcileHandPlugins({
      seat: 'HAND-ENT-1',
      runtime: 'claude-code',
      cliHome,
      sources: [{
        kind: 'enterprise-market',
        pluginId: 'booth-tools',
        version: '0.2.0',
        orgSlug: 'customer-k',
        marketplace: 'customer-k-internal',
        fetchBundle: async () => {
          fetches += 1;
          return { dir: entV1 };
        },
      }],
    });
    expect(r1.ok).toBe(true);
    expect(fetches).toBe(1);
    expect(r1.items[0]?.orgSlug).toBe('customer-k');
    expect(r1.items[0]?.installedVersion).toBe('0.2.0');

    const ledger1 = readClaudePackageLedger({ pluginsRoot: join(cliHome, 'plugins') });
    expect(ledger1.packages.find((p) => p.name === 'booth-tools@customer-k-internal')?.revision).toBe('0.2.0');

    const r2 = await reconcileHandPlugins({
      seat: 'HAND-ENT-1',
      runtime: 'claude-code',
      cliHome,
      sources: [{
        kind: 'enterprise-market',
        pluginId: 'booth-tools',
        version: '0.3.0',
        orgSlug: 'customer-k',
        marketplace: 'customer-k-internal',
        bundleDir: entV2,
      }],
    });
    expect(r2.ok).toBe(true);
    expect(r2.upgradedCount).toBe(1);
    expect(r2.items[0]?.previousVersion).toBe('0.2.0');
    expect(r2.items[0]?.installedVersion).toBe('0.3.0');
  });

  test('fails closed on path traversal, missing source, or sha256 mismatch without corrupting existing install', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-plugin-fail-'));
    dirs.push(root);
    const cliHome = join(root, 'home-agy');
    const v1 = makePluginBundle(root, 'elanous-mail', '1.0.0', 'good');

    const ok = await reconcileHandPlugins({
      seat: 'HAND-SAFE',
      runtime: 'agy',
      cliHome,
      sources: [{ kind: 'local', pluginId: 'elanous-mail', version: '1.0.0', sourceDir: v1 }],
    });
    expect(ok.ok).toBe(true);

    const bad = await reconcileHandPlugins({
      seat: 'HAND-SAFE',
      runtime: 'agy',
      cliHome,
      sources: [
        { kind: 'local', pluginId: '../escape', version: '1.0.0', sourceDir: v1 },
        { kind: 'local', pluginId: 'elanous-mail', version: '2.0.0', sourceDir: v1, expectedSha256: 'deadbeef' },
        { kind: 'local', pluginId: 'missing-plugin', version: '1.0.0', sourceDir: join(root, 'does-not-exist') },
      ],
    });
    expect(bad.ok).toBe(false);
    expect(bad.failedCount).toBe(3);

    // Existing v1.0.0 install remains completely intact
    const verify = await reconcileHandPlugins({
      seat: 'HAND-SAFE',
      runtime: 'agy',
      cliHome,
      sources: [{ kind: 'local', pluginId: 'elanous-mail', version: '1.0.0', sourceDir: v1 }],
    });
    expect(verify.ok).toBe(true);
    expect(verify.upToDateCount).toBe(1);
  });
});
