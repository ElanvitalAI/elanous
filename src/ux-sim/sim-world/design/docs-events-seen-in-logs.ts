// DOCS-EVENTS-SEEN-IN-LOGS — Document lifecycle events are visible in elanous logs.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { LogStore, logsDbPath } from '../../../mss/logging/log-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-EVENTS-SEEN-IN-LOGS', title: 'Document lifecycle events are visible in elanous logs',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const root = mkdtempSync(join(ctx.universeRoot, 'docs-events-')), project = join(root, 'project');
    mkdirSync(project, { recursive: true }); writeFileSync(join(project, 'note.md'), 'private document text');
    process.env.ELANOUS_STATE_DIR = join(root, 'state'); process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    const where = { resolveRepository: () => ({ repoRoot: project, repoSource: 'project' as const }) };
    const request = (suffix: string, init: RequestInit = {}) => handleDesignDocs(new Request(`http://127.0.0.1/v1/design/docs${suffix}`, { ...init,
      headers: { 'content-type': 'application/json', 'x-design-operation-id': `${ctx.scenarioId}-${ctx.seed}-${randomUUID()}-${suffix}` }, }), where);
    try {
      const opened = await (await request('?path=note.md')).json() as { version: string };
      const refusedMessage = 'The file changed after you opened it, so it was not saved.';
      writeFileSync(join(project, 'note.md'), 'changed by another person');
      const refused = await request('?path=note.md', { method: 'PUT', body: JSON.stringify({ text: 'private document text', version: opened.version }) });
      const reader = await request('?path=note.md&action=reader-failed', { method: 'POST', body: JSON.stringify({ message: 'The file could not be read. Try again.' }) });
      const made = await request('?action=new', { method: 'POST', body: JSON.stringify({ kind: 'requirements', name: 'made-up' }) });
      const store = LogStore.openReadOnly(logsDbPath());
      try {
        const rows = store.query({ exactCategories: ['design'], limit: 100 }).map(row => ({ event: row.event, ...JSON.parse(String(row.data)) }));
        const matching = rows.filter(row => row.event === 'design.docs.refused' && row.path === 'note.md' && row.reason === 'changed');
        const checks = [
          ['C1 refused event', refused.status === 409 && matching.length === 1 && matching[0]!.message === refusedMessage],
          ['C2 no document text', rows.every(row => JSON.stringify(row).indexOf('private document text') < 0 && JSON.stringify(row).indexOf('changed by another person') < 0)],
          ['E1 reader failure', reader.status === 200 && rows.filter(row => row.event === 'design.docs.reader-failed').length === 1],
          ['lifecycle events', rows.some(row => row.event === 'design.docs.opened') && rows.some(row => row.event === 'design.docs.made') && made.status === 200],
        ];
        ctx.recorder.event('design.docs.logs.observed', { events: rows.map(row => row.event), checks: checks.map(([name, ok]) => ({ name, ok })) });
        const failed = checks.filter(([, ok]) => !ok).map(([name]) => String(name));
        return failed.length ? simWorldFailure(`failed checks: ${failed.join(', ')}`) : { ok: true };
      } finally { store.close(); }
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
