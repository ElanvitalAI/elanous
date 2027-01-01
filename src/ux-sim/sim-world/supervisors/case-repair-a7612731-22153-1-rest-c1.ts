// CASE-REPAIR-A7612731-22153-1-REST-C1 — Plugin discovery and activation isolate runnable entries
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { isIsolatedStudioPlugin, StudioBoundaryUnavailable, type IsolatedStudioPlugin } from '../../../plugins/core/isolated-studio-runtime.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-A7612731-22153-1-REST-C1',
    title: 'Plugin discovery and activation isolate runnable entries',
    async run(ctx) {
      const originalStateDir = process.env.ELANOUS_STATE_DIR;
      const originalXdgDataHome = process.env.XDG_DATA_HOME;
      const stateRoot = join(ctx.universeRoot, 'state');
      const userDir = join(ctx.universeRoot, 'user');
      const packsDir = join(ctx.universeRoot, 'packs');
      const xdgDataHome = join(ctx.universeRoot, 'xdg-data');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(userDir, { recursive: true });
      mkdirSync(packsDir, { recursive: true });
      mkdirSync(xdgDataHome, { recursive: true });
      process.env.ELANOUS_STATE_DIR = stateRoot;
      process.env.XDG_DATA_HOME = xdgDataHome;
      resetPromptBankStoreForTests();

      const hostGlobal = globalThis as Record<string, unknown>;
      delete hostGlobal.__c1ImportExecuted;
      delete hostGlobal.__c1InitialStateExecuted;

      try {
        // 1. Non-studio runnable plugin (outside studios)
        const ordinaryDir = join(userDir, 'ordinary-plugin');
        mkdirSync(ordinaryDir, { recursive: true });
        const ordinaryImportMarker = join(ctx.universeRoot, 'ordinary-import.pid');
        const ordinaryInitMarker = join(ctx.universeRoot, 'ordinary-init.pid');
        writeFileSync(join(ordinaryDir, 'plugin.json'), JSON.stringify({
          id: 'ordinary-plugin',
          name: 'ordinary-plugin',
          version: '1.0.0',
          main: './plugin.ts',
        }));
        writeFileSync(join(ordinaryDir, 'plugin.ts'), [
          `import { writeFileSync } from 'node:fs';`,
          `writeFileSync(${JSON.stringify(ordinaryImportMarker)}, String(process.pid));`,
          `(globalThis as any).__c1ImportExecuted = true;`,
          `export default {`,
          `  name: 'ordinary-plugin',`,
          `  version: '1.0.0',`,
          `  description: 'ordinary plugin',`,
          `  panes: {},`,
          `  initialState() {`,
          `    writeFileSync(${JSON.stringify(ordinaryInitMarker)}, String(process.pid));`,
          `    (globalThis as any).__c1InitialStateExecuted = true;`,
          `    return { pid: process.pid };`,
          `  },`,
          `};`,
        ].join('\n'));

        // 2. Studio runnable plugin
        const studioDir = join(userDir, 'studio-plugin');
        mkdirSync(studioDir, { recursive: true });
        const studioImportMarker = join(ctx.universeRoot, 'studio-import.pid');
        const studioInitMarker = join(ctx.universeRoot, 'studio-init.pid');
        writeFileSync(join(studioDir, 'plugin.json'), JSON.stringify({
          id: 'studio-plugin',
          name: 'studio-plugin',
          version: '1.0.0',
          main: './plugin.ts',
          studio: {
            id: 'studio-plugin',
            name: { en: 'Studio Plugin' },
            packs: [],
            look: { theme: 'basic', icon: 'basic' },
            home: 'chat',
            menu: [],
            elans: [],
            weaves: [],
            access: { mode: 'free' },
          },
        }));
        writeFileSync(join(studioDir, 'plugin.ts'), [
          `import { writeFileSync } from 'node:fs';`,
          `try { writeFileSync(${JSON.stringify(studioImportMarker)}, String(process.pid)); } catch {}`,
          `(globalThis as any).__c1ImportExecuted = true;`,
          `export default {`,
          `  name: 'studio-plugin',`,
          `  version: '1.0.0',`,
          `  panes: {},`,
          `  onActivate() {`,
          `    try { writeFileSync(${JSON.stringify(studioInitMarker)}, String(process.pid)); } catch {}`,
          `    (globalThis as any).__c1InitialStateExecuted = true;`,
          `    return { pid: process.pid };`,
          `  },`,
          `};`,
        ].join('\n'));

        // 3. E1 fixtures: declaration-only studio, missing-pack studio, and multi-active plugins with tools
        const declStudioDir = join(userDir, 'decl-studio');
        mkdirSync(declStudioDir, { recursive: true });
        writeFileSync(join(declStudioDir, 'plugin.json'), JSON.stringify({
          id: 'decl-studio',
          name: 'decl-studio',
          version: '1.0.0',
          studio: {
            id: 'decl-studio',
            name: { en: 'Declared Studio' },
            packs: [],
            look: { theme: 'basic', icon: 'basic' },
            home: 'chat',
            menu: [],
            elans: [],
            weaves: [],
            access: { mode: 'free' },
          },
        }));

        const missingPackDir = join(userDir, 'missing-pack-studio');
        mkdirSync(missingPackDir, { recursive: true });
        writeFileSync(join(missingPackDir, 'plugin.json'), JSON.stringify({
          id: 'missing-pack-studio',
          name: 'missing-pack-studio',
          version: '1.0.0',
          studio: {
            id: 'missing-pack-studio',
            name: { en: 'Missing Pack Studio' },
            packs: ['missing-pack'],
            look: { theme: 'basic', icon: 'basic' },
            home: 'chat',
            menu: [],
            elans: [],
            weaves: [],
            access: { mode: 'free' },
          },
        }));

        for (const id of ['alpha-multi', 'beta-multi']) {
          const dir = join(userDir, id);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
            id,
            name: id,
            version: '1.0.0',
            main: './plugin.ts',
            allowMultiActive: true,
          }));
          writeFileSync(join(dir, 'plugin.ts'), [
            `export default {`,
            `  name: ${JSON.stringify(id)},`,
            `  version: '1.0.0',`,
            `  panes: {},`,
            `  initialState: () => ({ owner: ${JSON.stringify(id)} }),`,
            `  llmTools: [{ name: ${JSON.stringify(`${id}Tool`)}, description: 'tool', parameters: { type: 'object' }, handler: async () => ({ owner: ${JSON.stringify(id)} }) }],`,
            `};`,
          ].join('\n'));
        }

        const host = new PluginHost(
          { log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} },
          null,
          { userDir, packsDir, stateRoot },
        );

        await host.discover();
        const ordinaryImportedAtDiscovery = existsSync(ordinaryImportMarker);
        const studioImportedAtDiscovery = existsSync(studioImportMarker);
        const hostImportAtDiscovery = hostGlobal.__c1ImportExecuted === true;
        ctx.recorder.event('discovered', {
          ids: host.list().map(e => e.manifest.id),
          ordinaryImportedAtDiscovery,
          studioImportedAtDiscovery,
          hostImportAtDiscovery,
        });

        if (!host.list().some(e => e.manifest.id === 'ordinary-plugin')) {
          return simWorldFailure('ordinary-plugin missing from discovery', 'ordinary-plugin must be discovered from metadata');
        }
        if (!host.list().some(e => e.manifest.id === 'studio-plugin')) {
          return simWorldFailure('studio-plugin missing from discovery', 'studio-plugin must be discovered from metadata');
        }
        if (ordinaryImportedAtDiscovery || studioImportedAtDiscovery || hostImportAtDiscovery) {
          return simWorldFailure(
            'discovery imported runnable plugin entry into host process',
            'discovery must inspect metadata without importing or executing runnable entries',
          );
        }

        // Activate non-studio plugin: import & initialState must execute behind isolation boundary
        await host.activate('ordinary-plugin');
        const ordinaryActive = host.active();
        const ordinaryState = (ordinaryActive?.state ?? {}) as { pid?: number };
        const ordinaryImportPid = existsSync(ordinaryImportMarker) ? Number(readFileSync(ordinaryImportMarker, 'utf8').trim()) : NaN;
        const ordinaryInitPid = existsSync(ordinaryInitMarker) ? Number(readFileSync(ordinaryInitMarker, 'utf8').trim()) : NaN;
        const ordinaryHostImportAfter = hostGlobal.__c1ImportExecuted === true;
        const ordinaryHostInitAfter = hostGlobal.__c1InitialStateExecuted === true;
        ctx.recorder.event('activated-ordinary', {
          activeName: ordinaryActive?.name ?? null,
          hostPid: process.pid,
          ordinaryImportPid,
          ordinaryInitPid,
          statePid: ordinaryState.pid ?? null,
          ordinaryHostImportAfter,
          ordinaryHostInitAfter,
        });

        if (ordinaryActive?.name !== 'ordinary-plugin') {
          return simWorldFailure(`active=${ordinaryActive?.name}`, 'ordinary-plugin must activate');
        }
        await host.deactivate('ordinary-plugin');

        // Activate studio plugin: import & lifecycle must execute behind isolation boundary
        let studioBoundaryUnavailable = false;
        let studioProcessPid: number | null = null;
        let studioResultPid: number | null = null;
        let studioActiveName: string | null = null;
        try {
          await host.activate('studio-plugin');
          const studioActive = host.active();
          studioActiveName = studioActive?.name ?? null;
          const studioEntry = host.list().find(e => e.manifest.id === 'studio-plugin');
          if (studioEntry && isIsolatedStudioPlugin(studioEntry.plugin)) {
            const isolated = (studioEntry.plugin as IsolatedStudioPlugin).isolatedStudio;
            studioProcessPid = isolated.processPid;
            studioResultPid = (isolated.lastResult as { pid?: number } | undefined)?.pid ?? null;
          }
          await host.deactivate('studio-plugin');
        } catch (err) {
          if (process.platform !== 'linux' && err instanceof StudioBoundaryUnavailable) {
            studioBoundaryUnavailable = true;
          } else {
            throw err;
          }
        }
        const studioImportEscaped = existsSync(studioImportMarker);
        const studioInitEscaped = existsSync(studioInitMarker);
        const studioHostImportAfter = hostGlobal.__c1ImportExecuted === true;
        const studioHostInitAfter = hostGlobal.__c1InitialStateExecuted === true;
        ctx.recorder.event('activated-studio', {
          activeName: studioActiveName,
          hostPid: process.pid,
          studioBoundaryUnavailable,
          studioImportEscaped,
          studioInitEscaped,
          studioProcessPid,
          studioResultPid,
          studioHostImportAfter,
          studioHostInitAfter,
        });

        if (!studioBoundaryUnavailable && studioActiveName !== 'studio-plugin') {
          return simWorldFailure(`studioActive=${studioActiveName}`, 'studio-plugin must activate');
        }

        // C1: discovery inspects metadata without importing runnable entries (ordinary & studio),
        // and activation executes module import and lifecycle behind an isolation boundary for both.
        const discoveryIsolated = !ordinaryImportedAtDiscovery && !studioImportedAtDiscovery && !hostImportAtDiscovery;
        const ordinaryActivationIsolated = !ordinaryHostImportAfter && !ordinaryHostInitAfter && Number.isFinite(ordinaryImportPid) && Number.isFinite(ordinaryInitPid) && ordinaryImportPid !== process.pid && ordinaryInitPid !== process.pid && ordinaryState.pid === ordinaryInitPid;
        const studioActivationIsolated = !studioHostImportAfter && !studioHostInitAfter && !studioImportEscaped && !studioInitEscaped
          && (studioBoundaryUnavailable || (studioProcessPid !== null && studioProcessPid !== process.pid && studioResultPid === studioProcessPid));
        if (!discoveryIsolated || !ordinaryActivationIsolated || !studioActivationIsolated) {
          return simWorldFailure(
            `isolation failed: discovery=${discoveryIsolated} ordinary=${ordinaryActivationIsolated} studio=${studioActivationIsolated}`,
            'discovery and activation must isolate both ordinary and studio runnable entries',
          );
        }

        // U1: synthetic inputs for ordinary and studio plugins exercised through PluginHost.discover() and PluginHost.activate()
        if (ordinaryImportedAtDiscovery || studioImportedAtDiscovery || hostImportAtDiscovery || ordinaryImportPid === process.pid || ordinaryInitPid === process.pid || studioImportEscaped || studioInitEscaped || ordinaryState.pid !== ordinaryInitPid || (!studioBoundaryUnavailable && (studioProcessPid === process.pid || studioResultPid !== studioProcessPid))) {
          return simWorldFailure(
            `synthetic isolation check failed: ordinary=${ordinaryImportPid}/${ordinaryInitPid}/${ordinaryState.pid} studio=${studioProcessPid}/${studioResultPid} host=${process.pid}`,
            'synthetic inputs must not import at discovery and must run lifecycle in an isolated pid',
          );
        }

        // E1: previously delivered behaviors remain intact
        // E1a: declaration-only studio discovery & missing-pack studio visibility/refusal
        const studios = host.listStudios();
        const declStudioFound = studios.some(s => s.id === 'decl-studio');
        const missingPackVisible = studios.find(s => s.id === 'missing-pack-studio')?.missingPacks.includes('missing-pack') === true;
        let missingPackError = '';
        try {
          await host.activate('missing-pack-studio');
        } catch (err) {
          missingPackError = err instanceof Error ? err.message : String(err);
        }
        const missingPackRefused = missingPackVisible && missingPackError.includes('unknown "missing-pack"');

        // E1b: multi-active peer activation + tool dispatch
        await host.activate('alpha-multi');
        await host.activate('beta-multi');
        const activeNames = host.activePlugins().map(p => p.name);
        const alphaToolRes = await host.dispatchTool('alpha-multiTool', {});
        const betaToolRes = await host.dispatchTool('beta-multiTool', {});
        const multiActiveIntact = JSON.stringify(activeNames) === JSON.stringify(['alpha-multi', 'beta-multi']) && alphaToolRes.ok && betaToolRes.ok;
        await host.deactivateAll();

        // E1c: studio rollback on consecutive initialState failures while preserving peer studio and persistence across restart
        const studioMeta = {
          id: 'rollback-studio',
          name: { en: 'Rollback Studio' },
          packs: [],
          look: { theme: 'basic', icon: 'basic' },
          home: 'chat',
          menu: [],
          elans: [],
          weaves: [],
          access: { mode: 'free' },
        };
        const peerSrc = join(ctx.universeRoot, 'peer-studio');
        mkdirSync(peerSrc, { recursive: true });
        writeFileSync(join(peerSrc, 'plugin.json'), JSON.stringify({
          id: 'peer-studio',
          version: '7.0.0',
          studio: { ...studioMeta, id: 'peer-studio', name: { en: 'Peer Studio' } },
        }));
        await installPlugin(peerSrc, { root: stateRoot, yes: true });

        let rollbackChecked = false;
        let restoredVersion: string | undefined;
        let peerVersion: string | undefined;
        let activeAfterRollback: string | undefined;
        let restartedVersion: string | undefined;
        for (const [version, broken] of [['1.0.0', false], ['2.0.0', true]] as const) {
          const src = join(ctx.universeRoot, `rollback-${version}`);
          mkdirSync(src, { recursive: true });
          writeFileSync(join(src, 'plugin.json'), JSON.stringify({ id: 'rollback-studio', version, studio: studioMeta, main: './plugin.ts' }));
          writeFileSync(join(src, 'plugin.ts'), `export default { name: 'rollback-studio', version: '${version}', panes: {}, onActivate() { ${broken ? "throw new Error('broken studio')" : 'return { ok: true }'}; } };`);
          await installPlugin(src, { root: stateRoot, yes: true });
          if (version === '1.0.0') {
            await host.discover();
            try {
              await host.activate('rollback-studio');
              await host.deactivate('rollback-studio');
              rollbackChecked = true;
            } catch (err) {
              if (process.platform === 'linux' || !(err instanceof StudioBoundaryUnavailable)) throw err;
            }
          }
        }
        if (rollbackChecked) {
          await host.discover();
          let firstFailed = false;
          try { await host.activate('rollback-studio'); } catch { firstFailed = true; }
          if (!firstFailed) {
            return simWorldFailure('broken 2.0.0 studio did not fail activation', 'broken onActivate must still fail');
          }
          await host.activate('rollback-studio');
          restoredVersion = host.list().find(e => e.manifest.id === 'rollback-studio')?.manifest.version;
          peerVersion = host.list().find(e => e.manifest.id === 'peer-studio')?.manifest.version;
          activeAfterRollback = host.active()?.name;
          await host.deactivate('rollback-studio');

          const restarted = new PluginHost(
            { log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} },
            null,
            { userDir, packsDir, stateRoot },
          );
          await restarted.discover();
          restartedVersion = restarted.list().find(e => e.manifest.id === 'rollback-studio')?.manifest.version;
        }

        if (!declStudioFound || !missingPackRefused || !multiActiveIntact || (rollbackChecked && (restoredVersion !== '1.0.0' || activeAfterRollback !== 'rollback-studio' || peerVersion !== '7.0.0' || restartedVersion !== '1.0.0'))) {
          return simWorldFailure(
            `E1 failed: decl=${declStudioFound} missingPack=${missingPackRefused} multi=${multiActiveIntact} restored=${restoredVersion} active=${activeAfterRollback} peer=${peerVersion} restarted=${restartedVersion}`,
            'E1 previously delivered studio and plugin host behaviors must remain intact',
          );
        }

        return { ok: true };
      } finally {
        delete hostGlobal.__c1ImportExecuted;
        delete hostGlobal.__c1InitialStateExecuted;
        resetPromptBankStoreForTests();
        if (originalStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = originalStateDir;
        if (originalXdgDataHome === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = originalXdgDataHome;
      }
    },
  },
];
