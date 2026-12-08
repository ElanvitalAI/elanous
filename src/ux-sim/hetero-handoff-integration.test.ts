import { expect, test } from 'bun:test';
import { bodyRegistry } from './sim-world/worker/body-registry.js';
import { bodyFallback, bodyHandoffChanged, bodyOutputLine, bodyParity } from './sim-world/worker/body-parity.js';
import { childCompletionGraphRouting, childWorkGraph, childWorkGraphPublicationRefusal, handoffHashMismatch, timeoutPartialHandoff } from './sim-world/fleet/child-work-graph.js';
import { verbPlainDir, verbPlainDirChanged, verbPlainDirContract, verbPlainDirContractMissing, verbPlainDirNoHandoff } from './sim-world/graph/verb-plain-dir.js';

for (const scenario of [bodyRegistry, bodyParity, bodyFallback, bodyHandoffChanged, bodyOutputLine, childCompletionGraphRouting, childWorkGraph, childWorkGraphPublicationRefusal, handoffHashMismatch,
  timeoutPartialHandoff, verbPlainDir, verbPlainDirChanged, verbPlainDirNoHandoff, verbPlainDirContract, verbPlainDirContractMissing]) {
  test(scenario.name, async () => {
    const result = await scenario();
    if (!result.ok) throw new Error(`${result.reason}\n${JSON.stringify(result.observed)}`);
    expect(result.ok).toBe(true);
  });
}
