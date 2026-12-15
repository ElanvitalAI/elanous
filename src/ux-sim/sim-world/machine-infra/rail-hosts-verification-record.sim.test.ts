import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered verification scene observes a missing raw result and publishes only the successful record', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'rail-verification-world-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'machine-infra', only: 'RAIL-HOSTS-VERIFICATION-RECORD', seed: 1,
      engine: 'both', expectBaseFile: null, runId: 'rail-record-test', stateRoot, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => row.verdict)).toEqual(['pass', 'pass']);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.find(event => event.kind === 'machine-infra.rail-hosts-verification-record')?.data).toEqual({
        normal: { published: true, verdict: 'PASS' }, complete: true,
        writeFailure: { published: false, verdict: null, error: 'ENOTDIR' },
        readFailure: { published: false, verdict: null, error: 'ENOENT' }, rawResultMissing: true,
      });
      const root = join(row.dir, '..', '.universe', row.scenario + '@' + row.engine);
      const saved = JSON.parse(readFileSync(join(root, 'verification.json'), 'utf8'));
      expect(saved.records.map((r: { scenario: string }) => r.scenario)).toEqual([
        'HOSTFACTS-ROUTED', 'HOSTFACTS-MAINT-RESERVED', 'HOSTFACTS-LEDGER-FAULT', 'HOSTFACTS-ON-CHANGE',
      ]);
      expect(existsSync(join(root, 'HOSTFACTS-LEDGER-FAULT.json'))).toBe(false);
      expect(existsSync(join(root, 'missing.json'))).toBe(false);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
