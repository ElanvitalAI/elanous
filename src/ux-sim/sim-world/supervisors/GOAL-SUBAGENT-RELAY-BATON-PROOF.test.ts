import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cases, relayScene } from './GOAL-SUBAGENT-RELAY-BATON-PROOF.js';
import { relayReason } from '../../../worker/subagent-relay.js';
for (const kind of cases) test(`SUBAGENT-RELAY-BATON: ${kind}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-relay-'));
  try {
    expect(relayReason({ context_pct: 84, tool_errors: 2 }, root)).toBeNull();
    expect(await relayScene(root, kind)).toHaveProperty('receipt');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { clampOpsNumber } from '../../../kit/ops-values/reader.js';
import { relaySubagentPort, type RelayPorts } from '../../../worker/subagent-relay.js';
test('ledger thresholds override defaults, clamp on read, and cover every risk family', () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-relay-policy-'));
  const store = OpsValueStore.open(root)!;
  try {
    store.set('subagent-relay.yaml#context_pct', 90, 'OP', 'synthetic policy', null, new Date().toISOString());
    expect(relayReason({ context_pct: 85 }, root)).toBeNull();
    expect(relayReason({ context_pct: 90 }, root)).toBe('context_pct');
    expect(clampOpsNumber('subagent-relay.yaml#max_legs', 999)).toBe(20);
    for (const risk of [{ compactions: 2 }, { tool_errors: 3 }, { quality_drift: 2 }, { quota_used_pct: 95 },
      { memory_growth_mb: 512 }, { wall_budget_pct: 90 }, { host_load: 2 }, { authNearLimit: true }, { host: 'park' as const }])
      expect(relayReason(risk, root)).not.toBeNull();
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
test('failed initial subscription reaps the runner and a completed cell cannot replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-relay-watch-'));
  try {
    let end!: (r: { ok: boolean; text: string }) => void, reaped = 0;
    const p = relaySubagentPort({ spawn: () => ({ id: 'initial', done: new Promise(r => { end = r; }) }),
      abort: () => { reaped++; end({ ok: false, text: 'aborted' }); return true; }, steer: () => '' },
      { root, watch: () => { throw Error('synthetic subscription failure'); } } as unknown as RelayPorts);
    const input = { label: '..', owner: 'OP', goal: 'retain ownership' };
    expect((await p.spawn(input).done).ok).toBe(false);
    expect(reaped).toBe(1);
    expect(() => p.spawn(input)).toThrow('Existing relay receipt');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
