import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppSimulationStore } from './app-simulation-db.js';
import { createAppSimulationRoute } from './app-simulation-route.js';
import { fingerprintAppSourceDirectory } from './app-source-snapshot.js';

test('simulation binds built output and refuses a changed artifact without writing a receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-artifact-'));
  const source = join(root, 'app');
  mkdirSync(join(source, 'out'), { recursive: true });
  writeFileSync(join(source, 'app.yaml'), 'slug: demo\n');
  writeFileSync(join(source, 'out', 'index.html'), '<html>before</html>');
  const store = createAppSimulationStore(join(root, 'sim.sqlite'));
  try {
    let change = true;
    const route = createAppSimulationRoute({ store, authorize: () => true, hasApp: () => true, publish: () => {},
      fingerprintApp: () => fingerprintAppSourceDirectory(source),
      fingerprintArtifact: () => fingerprintAppSourceDirectory(source, { includeGeneratedFiles: true }),
      runSimulation: () => {
        if (change) writeFileSync(join(source, 'out', 'index.html'), '<html>after</html>');
        return { runId: 'run-1', events: [{ kind: 'app.sim.step', appId: 'demo', runId: 'run-1', ts: 1, data: { step: 'check', message: 'ok', receiptId: 'receipt-1' } }], receipts: [{ id: 'receipt-1', appId: 'demo', runId: 'run-1', outcome: 'passed', summary: 'ok' }] };
      },
    });
    const request = () => new Request('http://localhost/v1/apps/demo/simulations/run', { method: 'POST' });
    expect((await route(request()))?.status).toBe(502);
    expect(store.snapshot('demo').status).toBe('not-created');
    change = false;
    expect((await route(request()))?.status).toBe(200);
    expect(store.snapshot('demo').receipts[0]?.artifactFingerprint).toBe(fingerprintAppSourceDirectory(source, { includeGeneratedFiles: true }));
    expect(store.snapshot('demo').receipts[0]?.appFingerprint).toBe(fingerprintAppSourceDirectory(source));
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
