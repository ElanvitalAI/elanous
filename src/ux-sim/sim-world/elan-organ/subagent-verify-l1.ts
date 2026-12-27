import assert from 'node:assert/strict';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider } from '../../../llm/types.js';
import { createSubagentFleetDriver, agentRegistrySubagentPort } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import type { ReviewSnapshotPool } from '../../../worker/subagent-static-review.js';
import type { WorkerOwnEvent } from '../../../worker/contract.js';
import type { SimWorldScenario } from '../types.js';

type Case = 'shared' | 'write' | 'non-string' | 'stale' | 'missing' | 'cold';
const sha = 'a'.repeat(40);

/** Consumer-contract proof only: snapshot materialization is the predecessor's port.
 * Cold scene proves no subagent starts before acquisition; it does NOT certify a real pool build. */
export async function runStaticReviewScene(kind: Case, record: (kind: string, data: Readonly<Record<string, unknown>>) => void) {
  const registry = new AgentRegistry();
  const rows: WorkerOwnEvent[] = [];
  const reads: unknown[] = [];
  let releases = 0;
  let hostCalls = 0;
  let turns = 0;
  let unblock!: () => void;
  const ready = new Promise<void>((resolve) => { unblock = resolve; });
  const provider: LLMProvider = {
    name: 'fixture', defaultModel: 'fixture', available: () => true,
    async *chat() { throw new Error('Expected tool-capable subagent'); },
    async *streamChat(_messages, options) {
      assert.ok(options?.tools?.some((tool) => tool.name === 'SnapshotRead'));
      assert.ok(!options?.tools?.some((tool) => tool.name === 'Write'));
      if (turns++ === 0) yield { type: 'tool_call', id: 'read', name: 'SnapshotRead',
        args: kind === 'write' ? { operation: 'write', path: 'file.ts' } : kind === 'non-string' ? { operation: ['show'], path: '../outside' } : { operation: 'show', path: 'file.ts' } };
      else yield { type: 'text', delta: '{"verdict":"pass","findings":[]}' };
    },
  };
  const port = agentRegistrySubagentPort(registry, {
    definition: { name: 'fixture-reviewer', systemPrompt: 'Review the pinned source.', tools: ['Write'] },
    provider, tools: [{ name: 'Write', description: 'Inherited mutating tool', parameters: {} }],
    dispatchTool: async () => { hostCalls++; return 'written'; },
  });
  const pool: ReviewSnapshotPool = {
    async acquire(targetSha) {
      assert.equal(targetSha, sha);
      if (kind === 'cold') await ready;
      return { targetSha: kind === 'stale' ? 'b'.repeat(40) : sha, readOnly: true, sharedHit: kind !== 'cold',
        async readGit(operation, path) { reads.push({ operation, path }); return 'export const result = true;'; },
        async release() { releases++; } };
    },
  };
  const driver = createSubagentFleetDriver(port, undefined, kind === 'missing' ? undefined : pool);
  const policy = loadWorkerFleetPolicy();
  let finished!: () => void;
  const done = new Promise<void>((resolve) => { finished = resolve; });
  const spawn = driver.spawn({ owner: 'fixture', goal: 'Statically review the source',
    params: { staticReview: { verb: 'review', targetSha: sha } } }, policy.drivers.subagent,
  (row) => { rows.push(row); if (row.kind === 'result') finished(); }, policy);
  if (kind === 'missing' || kind === 'stale') {
    await assert.rejects(spawn, kind === 'missing' ? /blocked=needs CAPSULE-SNAPSHOT-POOL/ : /snapshot identity/);
    assert.equal(turns, 0);
    assert.equal(releases, kind === 'stale' ? 1 : 0);
  } else {
    if (kind === 'cold') { assert.equal(turns, 0); unblock(); }
    const handle = await spawn;
    await done;
    const output = await driver.collect!(handle.ref, policy.drivers.subagent, 'done');
    assert.equal(output.result?.ok, kind !== 'write' && kind !== 'non-string', `expected review ok=${kind !== 'write' && kind !== 'non-string'}, observed ${String(output.result?.ok)}; tasks=${JSON.stringify(registry.list().map((task) => ({ error: task.error, result: task.result })))}`);
    const receipt = JSON.parse(output.result!.summary);
    assert.equal(receipt.targetSha, sha);
    assert.equal(receipt.isolation, 'L1');
    assert.equal(receipt.reviewed, kind !== 'write' && kind !== 'non-string');
    assert.equal(receipt.sharedHit, kind !== 'cold');
    assert.equal(releases, 1);
    if (kind === 'write' || kind === 'non-string') {
      assert.deepEqual(reads, []);
      assert.ok(rows.some((row) => row.kind === 'output' && row.text.includes('EACCES')));
    } else assert.deepEqual(reads, [{ operation: 'show', path: 'file.ts' }]);
  }
  assert.equal(hostCalls, 0);
  record('subagent.static-review', { kind, rows, reads, releases, hostCalls });
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['shared', 'GOAL-SUBAGENT-VERB-VERIFY-L1-PROOF'],
  ['write', 'SUBAGENT-VERIFY-L1-WRITE-REFUSED'],
  ['stale', 'SUBAGENT-VERIFY-L1-STALE-SNAPSHOT'],
  ['missing', 'SUBAGENT-VERIFY-L1-MISSING-POOL'],
  ['cold', 'SUBAGENT-VERIFY-L1-COLD-WAIT'],
].map(([kind, id]) => ({ id, title: `L1 static review consumer: ${kind}`,
  run: (ctx) => runStaticReviewScene(kind as Case, (event, data) => ctx.recorder.event(event, data)) }));
