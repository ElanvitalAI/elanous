import { expect, test } from 'bun:test';
import { bodyFallback, bodyHandoffChanged, bodyOutputLine, bodyParity } from './sim-world/worker/body-parity.js';
import { childWorkGraph, childWorkGraphPublicationRefusal, handoffHashMismatch, timeoutPartialHandoff } from './sim-world/fleet/child-work-graph.js';
import { verbPlainDir, verbPlainDirChanged, verbPlainDirNoHandoff } from './sim-world/graph/verb-plain-dir.js';

for (const scenario of [bodyParity, bodyFallback, bodyHandoffChanged, bodyOutputLine, childWorkGraph, childWorkGraphPublicationRefusal, handoffHashMismatch,
  timeoutPartialHandoff, verbPlainDir, verbPlainDirChanged, verbPlainDirNoHandoff]) {
  test(scenario.name, async () => {
    const result = await scenario();
    if (!result.ok) throw new Error(`${result.reason}\n${JSON.stringify(result.observed)}`);
    expect(result.ok).toBe(true);
  });
}
