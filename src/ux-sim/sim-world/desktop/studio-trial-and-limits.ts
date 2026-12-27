// Exercise the shipped studio-discovery API and the actual studio list with isolated plugin files.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderStudioList } from '../../../../apps/pwa/src/components/shell/studio-list-render.js';
import { handleStudiosGet } from '../../../nexus/api/plugins-market.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-TRIAL-AND-LIMITS',
  title: 'A closed studio explains why it cannot be opened',
  async run(ctx) {
    const pluginDir = join(ctx.universeRoot, 'plugins-fixture');
    const studioDir = join(pluginDir, 'example');
    mkdirSync(studioDir, { recursive: true });
    writeFileSync(join(studioDir, 'plugin.json'), JSON.stringify({ id: 'example', name: 'Example', version: '1.0.0', studio: {
      id: 'example', name: { en: 'Example' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat',
      menu: [], elans: [], weaves: [], access: { mode: 'paid', plans: ['pro'] },
    } }));
    const response = await handleStudiosGet(new Request('http://localhost/v1/studios', { headers: { authorization: 'Bearer fixture-token' } }), {
      bearerToken: 'fixture-token', featureViewer: () => ({ member: true, paidOpen: true, plan: { currentTier: () => 'free' } }),
    }, ctx.universeRoot, [pluginDir]);
    if (response.status !== 200) return simWorldFailure(`studio discovery returned ${response.status}`);
    const body = await response.json() as { studios: Array<{ id: string; name: { en: string }; missingPacks: string[]; accessDecision: { allowed: boolean; reason: string } }> };
    const studio = body.studios.find(row => row.id === 'example');
    if (!studio) return simWorldFailure('paid studio missing from discovery');
    const html = renderStudioList([studio]);
    // Existing saved design work is accessed through the actual board read and export routes.
    const project = join(ctx.universeRoot, 'project');
    mkdirSync(project, { recursive: true });
    const board = createDesignBoard({ id: 'saved', projectId: 'person', title: 'Saved work', updatedAt: '2026-12-01T00:00:00.000Z', frames: [{
      id: 'home', title: 'Home', stepId: null, device: 'web', width: 320, height: 200,
      layers: [{ id: 'cta', name: 'CTA', kind: 'button', text: 'Start', tokenRefs: {}, style: { fill: '#112233' } }],
    }] });
    createDesignStore({ projectRoot: project }).saveBoard(board);
    const path = `${DESIGN_BOARDS_PATH}/saved`;
    const deps = { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' as const }) };
    const opened = await handleDesignBoards(new Request(`http://localhost${path}`), path, deps);
    const openedBody = await opened.json() as { board?: { title?: string } };
    const exported = await handleDesignBoards(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'export-frame', frameId: 'home' }) }), path, deps);
    const exportBody = await exported.json() as { files?: string[] };
    const svg = exportBody.files?.find(file => file.endsWith('.svg'));
    const checks = [studio.accessDecision.allowed === false, studio.accessDecision.reason === 'This needs the pro plan.', html.includes('This needs the pro plan.'), opened.status === 200 && openedBody.board?.title === 'Saved work', exported.status === 200 && !!svg && readFileSync(join(project, svg), 'utf8').includes('>Start</text>')];
    ctx.recorder.event('studio-trial.check', { checks });
    return checks.every(Boolean) ? { ok: true } : simWorldFailure(`closed studio reason not shown: ${JSON.stringify(checks)}`);
  },
}];
