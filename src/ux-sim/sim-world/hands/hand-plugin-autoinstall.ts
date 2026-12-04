// HAND-PLUGIN-AUTOINSTALL: distinguish the mission boot path from the standalone reconciler.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexBackend, runAgentMission, setAgentMissionTimingForTest } from '../../../agent-mission/driver.js';
import { reconcileHandPlugins } from '../../../agent-mission/plugin-autoinstall.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-PLUGIN-AUTOINSTALL',
  title: 'Fresh hand boot installs matching plugin versions and upgrades once',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'home');
    const receipts = join(root, 'receipts');
    const pluginId = `sim-fixture-${ctx.seed}`;
    const bundle = (version: string) => {
      const dir = join(root, `bundle-${version}`);
      mkdirSync(join(dir, 'hooks'), { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: pluginId, version }));
      writeFileSync(join(dir, 'hooks', 'hooks.json'), '{}');
      return dir;
    };
    const v1 = bundle('1.0.0');
    const v2 = bundle('1.1.0');
    const receiptPath = join(receipts, 'hand-plugin-receipt-HAND-SIM-codex.json');
    const restoreTiming = setAgentMissionTimingForTest({ readyQuietMs: 20, pollMs: 5, keystrokeGapMs: 0 });
    let launched = false;
    try {
      await runAgentMission({
        mission: 'Simulated hand boot', repo: root, branch: 'sim', agent: codexBackend,
        evidence: { kind: 'doc', dirRel: 'docs', glob: /fixture/ }, memory: false,
        enhance: false, commit: false, resources: 'off', screensDir: join(root, 'screens'),
      }, {
        createWorktree: (() => ({ path: root, branch: 'sim', base: 'HEAD' })) as never,
        recordWorktreeProvenance: () => {},
        startPty: ((opts) => {
          launched = true;
          return { id: opts.id!, kind: opts.kind!, nickname: 'sim', accessMode: 'auto',
            isAlive: () => true, canWrite: () => true, drainDelta: () => '', renderScreen: async () => 'ready',
            renderScreenPng: async () => null, write: () => {}, kill: () => {} } as unknown as PtyHandle;
        }),
        runControlLoop: async () => ({ termination: { kind: 'success' }, steps: 1 }) as never,
        checkEvidence: () => ({ ok: true, path: root }),
      });
    } finally { restoreTiming(); }
    const bootReceipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : null;
    ctx.recorder.event('hand-plugin.boot', { launched, receipt: bootReceipt });

    // Exercise the real reconciliation path independently: prove the update check is literal,
    // while not pretending an explicit reconciler call was an automatic mission boot.
    const base = { seat: 'HAND-SIM', runtime: 'codex' as const, cliHome: home, receiptDir: receipts };
    const first = await reconcileHandPlugins({ ...base, sources: [{ kind: 'local', pluginId, version: '1.0.0', sourceDir: v1 }] });
    const update = await reconcileHandPlugins({ ...base, sources: [{ kind: 'local', pluginId, version: '1.1.0', sourceDir: v2 }] });
    const repeat = await reconcileHandPlugins({ ...base, sources: [{ kind: 'local', pluginId, version: '1.1.0', sourceDir: v2 }] });
    ctx.recorder.event('hand-plugin.reconcile', { first, update, repeat });
    if (!launched || bootReceipt?.items?.[0]?.installedVersion !== '1.0.0') {
      return { ok: false, reason: 'mission boot does not reconcile plugins or write a version receipt', diff: `expected boot receipt version 1.0.0; launched=${launched}, receipt=${JSON.stringify(bootReceipt)}` };
    }
    if (first.items[0]?.installedVersion !== '1.0.0' || update.upgradedCount !== 1 || update.items[0]?.previousVersion !== '1.0.0' || update.items[0]?.installedVersion !== '1.1.0' || repeat.upToDateCount !== 1 || repeat.upgradedCount !== 0) {
      return { ok: false, reason: 'plugin update does not reconcile exactly once', diff: JSON.stringify({ first, update, repeat }) };
    }
    return { ok: true };
  },
}];
