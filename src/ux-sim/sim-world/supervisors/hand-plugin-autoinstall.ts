// SIM-WORLD supervisors · HAND-PLUGIN-AUTOINSTALL (0.4.5 P0 · TC)
// Proves fresh hand boot across agy, Claude Code, and codex installs both builtin and enterprise market
// (ENT-MARKET-SERVE) plugins to exact desired versions with durable receipts, stays idempotent on repeat
// boot, upgrades cleanly on version bump, and fails closed on SHA-256 mismatch preserving the live version.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readClaudePackageLedger } from '../../../plugins/adapters/claude-package.js';
import { reconcileHandPlugins, type HandCliRuntime } from '../../../agent-mission/plugin-autoinstall.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function writeBundle(root: string, id: string, version: string, tag: string): string {
  const dir = join(root, `${id}-${version}`);
  mkdirSync(join(dir, 'hooks'), { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id, name: id, version, tag }, null, 2));
  writeFileSync(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ id, version, tag }));
  return dir;
}

async function sceneHandPluginAutoinstall(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `hand-plugin-auto-s${seed}`);
  const receiptDir = join(root, 'receipts');
  mkdirSync(receiptDir, { recursive: true });

  const localPkg = `sim-mail-pkg-${seed}`;
  const orgPkg = `sim-org-pkg-${seed}`;
  const mailV1 = writeBundle(root, localPkg, '1.0.0', `s${seed}-v1`);
  const mailV2 = writeBundle(root, localPkg, '1.1.0', `s${seed}-v2`);
  const entV1 = writeBundle(root, orgPkg, '0.2.0', `s${seed}-org-v1`);
  const entV2 = writeBundle(root, orgPkg, '0.3.0', `s${seed}-org-v2`);

  const runtimes: readonly HandCliRuntime[] = ['agy', 'claude-code', 'codex'];
  let installedTotal = 0;
  let upgradedTotal = 0;
  let upToDateTotal = 0;

  for (const runtime of runtimes) {
    const cliHome = join(root, `cli-${runtime}`);
    const seat = `HAND-SIM-${runtime.toUpperCase()}-S${seed}`;

    // 1. Fresh boot -> installs both builtin & enterprise market plugin
    const boot1 = await reconcileHandPlugins({
      seat,
      runtime,
      cliHome,
      receiptDir,
      sources: [
        { kind: 'local', pluginId: localPkg, version: '1.0.0', sourceDir: mailV1 },
        { kind: 'enterprise-market', pluginId: orgPkg, version: '0.2.0', orgSlug: 'customer-k', marketplace: 'customer-k-internal', bundleDir: entV1 },
      ],
      now: () => new Date(Date.parse('2026-12-01T08:00:00Z') + seed * 1000),
    });
    if (!boot1.ok || boot1.installedCount !== 2) {
      return fail('fresh-boot-install-mismatch', `${runtime}: ${JSON.stringify(boot1)}`);
    }
    installedTotal += boot1.installedCount;

    if (runtime === 'claude-code') {
      const ledger = readClaudePackageLedger({ pluginsRoot: join(cliHome, 'plugins') });
      if (ledger.status !== 'ok' || ledger.packages.length !== 2) {
        return fail('claude-ledger-unreadable', JSON.stringify(ledger));
      }
    }

    // 2. Idempotent repeat boot -> up-to-date
    const boot2 = await reconcileHandPlugins({
      seat,
      runtime,
      cliHome,
      receiptDir,
      sources: [
        { kind: 'local', pluginId: localPkg, version: '1.0.0', sourceDir: mailV1 },
        { kind: 'enterprise-market', pluginId: orgPkg, version: '0.2.0', orgSlug: 'customer-k', marketplace: 'customer-k-internal', bundleDir: entV1 },
      ],
    });
    if (!boot2.ok || boot2.upToDateCount !== 2) {
      return fail('repeat-boot-not-idempotent', `${runtime}: ${JSON.stringify(boot2)}`);
    }
    upToDateTotal += boot2.upToDateCount;

    // 3. Upgrade pass -> v1.1.0 & v0.3.0
    const boot3 = await reconcileHandPlugins({
      seat,
      runtime,
      cliHome,
      receiptDir,
      sources: [
        { kind: 'local', pluginId: localPkg, version: '1.1.0', sourceDir: mailV2 },
        { kind: 'enterprise-market', pluginId: orgPkg, version: '0.3.0', orgSlug: 'customer-k', marketplace: 'customer-k-internal', bundleDir: entV2 },
      ],
    });
    if (!boot3.ok || boot3.upgradedCount !== 2) {
      return fail('upgrade-pass-mismatch', `${runtime}: ${JSON.stringify(boot3)}`);
    }
    upgradedTotal += boot3.upgradedCount;

    // 4. Fail-closed on tampered SHA-256 without overwriting v1.1.0
    const bad = await reconcileHandPlugins({
      seat,
      runtime,
      cliHome,
      sources: [
        { kind: 'local', pluginId: localPkg, version: '2.0.0', sourceDir: mailV2, expectedSha256: '00000000' },
      ],
    });
    if (bad.ok || bad.failedCount !== 1 || bad.items[0]?.installedVersion !== '1.1.0') {
      return fail('tampered-sha-not-rejected', `${runtime}: ${JSON.stringify(bad)}`);
    }
  }

  ctx.recorder.event('sup:hand-plugin-autoinstall', {
    seed,
    engine: ctx.engine,
    installedTotal,
    upToDateTotal,
    upgradedTotal,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HAND-PLUGIN-AUTOINSTALL-SUPERVISORS',
    title: 'HAND-PLUGIN-AUTOINSTALL: fresh boot installs builtin + enterprise market plugins across agy/claude-code/codex, upgrades cleanly, and fails closed on tampered sha256',
    run: sceneHandPluginAutoinstall,
  },
];
