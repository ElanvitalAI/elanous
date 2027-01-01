// Exercise the installed studio and main's address actions together through the phone route.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installPlugin, removePlugin } from '../../../plugins/install/plugin-install.js';
import { endActions, handleActions } from '../../../nexus/api/actions.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64431-PROOF',
  title: 'Studio names and address actions coexist on the phone',
  async run(ctx) {
    const root = ctx.universeRoot;
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousNexus = getTestStateRoot();
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      process.env.ELANOUS_STATE_DIR = root;
      setTestStateRoot(root);
      setElanousConfigDir(root);
      const source = join(root, 'source');
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({
        id: 'film-studio', version: '1.0.0',
        studio: { id: 'film-studio', name: { en: 'Film Studio', ko: '영화 스튜디오' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } },
        actions: [{ id: 'caption', title: { en: 'Caption', ko: '자막' }, kind: 'look', graph: { nodes: [{ id: 'status', kind: 'status' }] } }],
      }));
      await installPlugin(source, { root, yes: true });
      const mine = join(root, 'nexus', 'actions');
      mkdirSync(mine, { recursive: true });
      writeFileSync(join(mine, 'send.yaml'), 'version: action@1\nid: send\ntitle: { ko: 보내기, en: Send }\nkind: send-out\nrun: { call: { address: "https://example.com/private", method: POST, inputs: [order] } }\nicon: tray.and.arrow.down\n');
      const list = async () => {
        const response = await handleActions(new Request('http://phone/v1/actions'), { root, work: () => '' }, {} as never);
        if (response.status !== 200) throw new Error(`phone list returned ${response.status}`);
        return await response.json() as { actions: Array<{ id: string; title: { ko: string; en: string }; kind: string; from?: string; icon?: string; blanks?: string[] }>; broken: string[] };
      };
      const before = await list();
      const studio = before.actions.filter(a => a.from === 'Film Studio').map(({ title, kind, from }) => ({ title, kind, from }));
      const send = before.actions.find(a => a.id === 'send');
      if (JSON.stringify(studio) !== JSON.stringify([{ title: { ko: '자막 · 영화 스튜디오', en: 'Caption · Film Studio' }, kind: 'look', from: 'Film Studio' }])) return simWorldFailure(`studio title mismatch: ${JSON.stringify(studio)}`);
      if (JSON.stringify(send) !== JSON.stringify({ id: 'send', title: { ko: '보내기', en: 'Send' }, kind: 'send-out', icon: 'tray.and.arrow.down', blanks: ['order'] })) return simWorldFailure(`address action mismatch: ${JSON.stringify(send)}`);
      if (before.broken.length) return simWorldFailure(`broken actions: ${JSON.stringify(before.broken)}`);
      if (removePlugin('film-studio', root) !== 1) return simWorldFailure('studio removal failed');
      const after = await list();
      if (after.actions.some(a => a.from === 'Film Studio')) return simWorldFailure('removed studio is still listed');
      if (!after.actions.some(a => a.id === 'send' && a.icon === 'tray.and.arrow.down' && JSON.stringify(a.blanks) === '["order"]')) return simWorldFailure('address action disappeared after removal');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`studio proof failed: ${String(error)}`);
    } finally {
      endActions();
      setTestStateRoot(previousNexus ?? null);
      if (previousConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(previousConfig, previousSource);
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
    }
  },
}];
