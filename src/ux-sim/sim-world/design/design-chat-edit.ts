import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { driveChatEdit } from '../../../../apps/pwa/src/components/design/sim-chat-edit-driver.js';
import { getDesignBoard } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-CHAT-EDIT',
  title: 'Preview a design chat edit before applying',
  async run(ctx) {
    const projectRoot = mkdtempSync(join(ctx.universeRoot, 'chat-edit-'));
    const store = createDesignStore({ projectRoot });
    store.saveBoard(createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', updatedAt: '2026-12-01T00:00:00.000Z', themeTokens: { ink: '#777777', surface: '#888888' }, frames: [
      { id: 'first', title: 'First', stepId: null, device: 'mobile', width: 390, height: 844, layers: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: { fill: 'surface', foreground: 'ink' }, style: { radius: 4 } }] },
      { id: 'other', title: 'Other', stepId: null, device: 'mobile', width: 390, height: 844, layers: [{ id: 'outside', name: 'Outside', kind: 'button', tokenRefs: {} }] },
    ] }));
    let answer = { layerId: 'button', property: 'radius', value: 16 };
    const deps = { resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' as const }), askEdit: async () => JSON.stringify({ edits: [answer] }) };
    const base = `http://${ctx.scenarioId.toLowerCase()}`;
    const client = { fetchResponse: (path: string, init?: RequestInit) => { const url = new URL(path, base); return handleDesignBoards(new Request(url, init), url.pathname, deps); } };
    const loaded = await getDesignBoard(client, 'board');
    if (!loaded.ok) return { ok: false, reason: 'Could not load board', diff: loaded.reason };
    const file = join(projectRoot, '.elanous', 'design', 'boards', 'board.json');
    const radius = () => store.loadBoard('board')?.frames[0]?.layers[0]?.style?.radius;
    const observed = await driveChatEdit(client, loaded.board, 'first', value => { answer = { layerId: 'button', property: 'radius', value }; }, radius);
    const before = readFileSync(file);
    answer = { layerId: 'outside', property: 'radius', value: 16 };
    const refused = await client.fetchResponse('/v1/design/boards/board', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'propose-edit', frameId: 'first', say: 'Round it' }) });
    const rejection = await refused.json() as { ok: boolean };
    const same = before.equals(readFileSync(file));
    const checks = { preview: observed.preview.includes('4') && observed.preview.includes('16'), oneDiff: observed.count === 1, warning: observed.preview.includes('Warning'), cancel: observed.canceled && observed.afterCancel === 4, apply16: observed.afterApply === 16, preview12: observed.second.includes('12'), apply12: observed.final === 12, refused: !refused.ok && rejection.ok === false, unchanged: same };
    ctx.recorder.event('chat-edit', { observed, checks });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
    return failed.length ? { ok: false, reason: 'Chat edit failed', diff: `${failed.join(', ')}: ${JSON.stringify(observed)}` } : { ok: true };
  },
}];
