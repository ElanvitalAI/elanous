// APPS-BUILD-LOG-KEPT — the page of one version shows its steps, times, outcome and failing line,
// and a line that looks like a key is masked before it is written.
import { strict as assert } from 'node:assert';
import { readFileSync, statSync } from 'node:fs';
import { createBuildLogStore } from '../../../app-run/build-log.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import type { SimWorldScenario } from '../types.js';

const SECRET = 'sk_test_abcdefghijklmnopqrstuvwx';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPS-BUILD-LOG-KEPT',
    title: 'After a build the page shows the steps, times, outcome, the failing line, and a masked key',
    async run(ctx) {
      const store = createBuildLogStore({
        root: ctx.universeRoot,
        appId: 'notes',
        versionId: 'v5',
        policy: { maxBytes: 4096 },
      });
      const written = store.write({
        name: 'check',
        startedAt: '2026-01-01T00:00:00Z',
        endedAt: '2026-01-01T00:00:02Z',
        outcome: 'failed',
        failingLine: 'FAIL tests/main.test.ts: expected 200',
        checkOutput: `compile error\nAPI_KEY=${SECRET}`,
      });
      assert.equal(written.outcome, 'failed');
      assert.equal(written.cut, false);
      assert.equal(written.steps[0]?.name, 'check');
      assert.equal(written.steps[0]?.startedAt, '2026-01-01T00:00:00Z');
      assert.equal(written.steps[0]?.endedAt, '2026-01-01T00:00:02Z');
      assert.equal(written.steps[0]?.failingLine, 'FAIL tests/main.test.ts: expected 200');

      const disk = readFileSync(store.path, 'utf8');
      assert.equal(disk.includes(SECRET), false, 'a key-shaped line must be masked before it is written');
      assert.ok(disk.includes('[REDACTED]'), 'the masked marker is on disk');
      assert.ok(statSync(store.path).size <= 4096);

      const source = { root: ctx.universeRoot } as AppCardSources;
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/notes/build-log/v5'), source);
      assert.equal(response.status, 200);
      const body = await response.json() as {
        log: {
          versionId: string;
          outcome: string;
          cut: boolean;
          steps: { name: string; outcome: string; startedAt: string; endedAt?: string; failingLine?: string; checkOutput?: string }[];
        };
      };
      assert.equal(body.log.versionId, 'v5');
      assert.equal(body.log.outcome, 'failed');
      assert.equal(body.log.steps[0]?.name, 'check');
      assert.equal(body.log.steps[0]?.outcome, 'failed');
      assert.equal(body.log.steps[0]?.startedAt, '2026-01-01T00:00:00Z');
      assert.equal(body.log.steps[0]?.endedAt, '2026-01-01T00:00:02Z');
      assert.equal(body.log.steps[0]?.failingLine, 'FAIL tests/main.test.ts: expected 200');
      assert.equal(JSON.stringify(body.log).includes(SECRET), false);

      const missing = await handleMyApps(new Request('http://localhost/v1/my-apps/notes/build-log/missing'), source);
      assert.equal(missing.status, 404);

      const oversized = createBuildLogStore({
        root: ctx.universeRoot,
        appId: 'notes',
        versionId: 'v6',
        policy: { maxBytes: 512 },
      });
      const cut = oversized.write({
        name: 'check',
        startedAt: '2026-01-01T00:01:00Z',
        endedAt: '2026-01-01T00:01:03Z',
        outcome: 'failed',
        failingLine: 'FAIL tests/main.test.ts: expected 200',
        checkOutput: 'BEGIN\n' + 'x'.repeat(3000) + '\nEND',
      });
      assert.equal(cut.cut, true, 'a log past the limit says it was cut');
      assert.ok(statSync(oversized.path).size <= 512);
      assert.equal(cut.steps[0]?.name, 'check');
      assert.equal(cut.steps[0]?.failingLine, 'FAIL tests/main.test.ts: expected 200');

      ctx.recorder.event('build-log-kept', { version: 'v5', outcome: 'failed', masked: true, cut: cut.cut });
      return { ok: true };
    },
  },
];
