import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import { simWorldScenarios as desktop } from '../desktop/studio-declared.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-7C155D0826',
  title: 'Studio discovery does not require immediate execution',
  async run(ctx) {
    const marker = join(ctx.universeRoot, 'studio-fixtures', 'legacy.loaded');
    const original = PluginHost.prototype.discover;
    PluginHost.prototype.discover = async function () {
      await original.call(this);
      // Model the observable result of discovery that has not executed legacy code.
      rmSync(marker, { force: true });
    };
    try {
      const checks = new Map<string, unknown>();
      const recorder = ctx.recorder;
      const result = await desktop.find(row => row.id === 'STUDIO-DECLARED')!.run({
        ...ctx,
        recorder: { ...recorder, event: (kind: string, data: any) => {
          checks.set(data.name, data.actual);
          recorder.event(kind, data);
        } } as typeof recorder,
      });
      if (existsSync(marker)) return simWorldFailure('legacy marker must be absent');
      if (checks.get('legacy plugin loaded') !== true) return simWorldFailure('legacy plugin must remain listed');
      if (checks.get('unknown-pack not listed') !== false) return simWorldFailure('invalid pack must be rejected');
      if (checks.get('bad-mode code not loaded') !== false) return simWorldFailure('invalid code must not execute');
      return result;
    } finally {
      PluginHost.prototype.discover = original;
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-65872-PROOF',
  title: 'Repaired studio declarations remain isolated',
  async run(ctx) {
    const result = await simWorldScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    const root = join(ctx.universeRoot, 'studio-fixtures');
    for (const id of ['unknown-pack', 'bad-mode']) {
      const path = join(root, id, 'plugin.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      manifest.studio.packs = [];
      manifest.studio.access = { mode: 'free' };
      writeFileSync(path, JSON.stringify(manifest));
    }
    const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null,
      { userDir: root, packsDir: join(root, 'packs'), stateRoot: ctx.universeRoot });
    await host.discover();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const previousXdg = process.env.XDG_DATA_HOME;
    resetPromptBankStoreForTests();
    process.env.XDG_DATA_HOME = ctx.universeRoot;
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
      for (const id of ['unknown-pack', 'bad-mode']) {
        if (!host.list().some(entry => entry.manifest.id === id)) return simWorldFailure(`${id} is not visible after repair`);
        let refused = '';
        try { await host.activate(id); } catch (error) { refused = String(error); }
        if (!refused.includes('restricted studio boundary')) return simWorldFailure(`${id} did not fail closed: ${refused}`);
        if (existsSync(join(root, `${id}.loaded`))) return simWorldFailure(`${id} ran outside the boundary`);
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
      resetPromptBankStoreForTests();
      if (previousXdg === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previousXdg;
    }
    return { ok: true };
  },
}];
