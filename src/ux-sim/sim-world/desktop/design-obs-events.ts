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
    const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const root = join(ctx.universeRoot, `design-observation-${randomUUID()}`);
    mkdirSync(root, { recursive: true });
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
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
      let rows, synthetic;
      try {
        rows = store.query({ surfaces: ['design'], limit: 100 });
        synthetic = store.query({ surfaces: ['design'], events: ['design.edit', 'design.apply'], limit: 100 });
      } finally { store.close(); }
      const observed = rows.map(row => ({ event: row.event, ...JSON.parse(String(row.data)) })).sort((a, b) => a.event.localeCompare(b.event) || a.outcome.localeCompare(b.outcome));
      const expected = [
        { event: 'design.apply', action: 'apply', outcome: 'refused', reason: 'apply-failed' },
        { event: 'design.apply', action: 'apply', outcome: 'success' },
        { event: 'design.create', action: 'create', outcome: 'success' },
        { event: 'design.edit', action: 'edit', outcome: 'success' },
        { event: 'design.home', action: 'home', outcome: 'success' },
      ];
      ctx.recorder.event('design.logs.observed', { observed });
      // The filtered logs query selects the three operations, excluding home/create setup.
      const count = (event: string, outcome: string) => observed.filter(row => row.event === event && row.outcome === outcome).length;
      const cases = [
        { part: 'U1.4 합성 이벤트 조회 결과', event: 'edit, apply, refusal', expect: 3, observed: synthetic.length },
        { part: 'C1.1 Design 행위 기록', event: 'home success', expect: 1, observed: count('design.home', 'success') },
        { part: 'E1.1 같은 이벤트 재전송 중복 제거', event: 'edit including retry', expect: 1, observed: observed.filter(row => row.event === 'design.edit').length },
        { part: 'U1.1 합성 편집 이벤트 기록', event: 'edit success', expect: 1, observed: count('design.edit', 'success') },
        { part: 'U1.2 합성 적용 이벤트 기록', event: 'apply success', expect: 1, observed: count('design.apply', 'success') },
        { part: 'U1.3 합성 거부 이벤트 기록', event: 'apply refused', expect: 1, observed: count('design.apply', 'refused') },
      ];
      const failures: string[] = [];
      for (const row of cases) {
        if (row.observed !== row.expect) failures.push(`${row.part} ${row.event}: expected ${row.expect}, observed ${row.observed}`);
      }
      if (home.status !== 200 || created.status !== 201 || edited.status !== 200 || retry.status !== 409 || applied.status !== 200 || refusal.status !== 400 || JSON.stringify(observed) !== JSON.stringify(expected)) {
        failures.push(`Existing request and log checks: expected statuses 200,201,200,409,200,400 and ${JSON.stringify(expected)}, observed statuses ${[home.status, created.status, edited.status, retry.status, applied.status, refusal.status]} and ${JSON.stringify(observed)}`);
      }
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    }
  },
}];
