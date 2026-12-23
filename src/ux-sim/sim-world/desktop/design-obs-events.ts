// Exercise the real Design route and the same log reader as elanous logs.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { LogStore, logsDbPath } from '../../../mss/logging/log-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-OBS-EVENTS', title: 'Design actions appear once in logs',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR;
    const root = join(ctx.universeRoot, `design-observation-${randomUUID()}`);
    mkdirSync(root, { recursive: true });
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    new LogStore().close(); // An empty log database is a valid observation, not an infrastructure error.
    const path = '/v1/design/boards';
    const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }) };
    const call = (method: string, suffix: string, operationId: string, body?: unknown, home = false) => {
      const url = path + suffix;
      return handleDesignBoards(new Request(`http://127.0.0.1${url}`, { method,
        headers: { 'x-design-operation-id': operationId, ...(home ? { 'x-design-home': '1' } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), url, deps);
    };
    try {
      const home = await call('GET', '', 'home', undefined, true);
      const created = await call('POST', '', 'create', { id: 'sample', projectId: 'sample', title: 'Sample' });
      const createdBody = await created.json() as { board: Record<string, unknown> };
      const edited = await call('PUT', '/sample', 'edit', { ...createdBody.board, title: 'Edited' });
      const retry = await call('PUT', '/sample', 'edit', { ...createdBody.board, title: 'Edited' });
      const applied = await call('POST', '/sample', 'apply', { systemId: 'brutalism' });
      const refusal = await call('POST', '/sample', 'refusal', { systemId: '../missing' });
      const store = LogStore.openReadOnly(logsDbPath());
      let rows;
      try { rows = store.query({ surfaces: ['design'], limit: 100 }); } finally { store.close(); }
      const observed = rows.map(row => ({ event: row.event, ...JSON.parse(String(row.data)) })).sort((a, b) => a.event.localeCompare(b.event) || a.outcome.localeCompare(b.outcome));
      const expected = [
        { event: 'design.apply', action: 'apply', outcome: 'refused', reason: 'apply-failed' },
        { event: 'design.apply', action: 'apply', outcome: 'success' },
        { event: 'design.create', action: 'create', outcome: 'success' },
        { event: 'design.edit', action: 'edit', outcome: 'success' },
        { event: 'design.home', action: 'home', outcome: 'success' },
      ];
      ctx.recorder.event('design.logs.observed', { observed });
      if (home.status !== 200 || created.status !== 201 || edited.status !== 200 || retry.status !== 409 || applied.status !== 200 || refusal.status !== 400 || JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, diff: `statuses=${[home.status, created.status, edited.status, retry.status, applied.status, refusal.status]} events=${JSON.stringify(observed)}` };
      }
      return { ok: true };
    } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
  },
}];
