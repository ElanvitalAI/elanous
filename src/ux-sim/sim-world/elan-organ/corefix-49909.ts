import { AgentRegistry } from '../../../agent/registry.js';
import { withFakeModelScene, testFakeLlmProvider, type FakeModelScene } from '../../fake-llm.js';
import { agentRegistrySubagentPort, createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import type { ReviewSnapshotPool } from '../../../worker/subagent-static-review.js';
import type { WorkerOwnEvent } from '../../../worker/contract.js';
import type { SimWorldScenario } from '../types.js';

const sha = 'a'.repeat(40);
export async function exercise(kind: 'normal' | 'release' | 'operation') {
  const rows: WorkerOwnEvent[] = [];
  const reads: unknown[] = [];
  let releases = 0;
  const scene: FakeModelScene = { ordinaryTool: 'SnapshotRead', requests: [], steps: [
    { type: 'tool_call', id: 'read', name: 'SnapshotRead', args: kind === 'operation' ? { operation: ['show'], path: '../outside' } : { operation: 'show', path: 'file.ts' } },
    { type: 'text', delta: '{"verdict":"pass","findings":[]}' },
  ] };
  const port = agentRegistrySubagentPort(new AgentRegistry(), {
    definition: { name: 'reviewer', systemPrompt: 'Review source', tools: [] }, provider: testFakeLlmProvider,
  });
  const pool: ReviewSnapshotPool = { async acquire(targetSha) { return {
    targetSha, readOnly: true, sharedHit: true,
    async readGit(operation, path) { reads.push({ operation, path }); return 'source'; },
    async release() { releases++; if (kind === 'release') throw new Error('release rejected'); },
  }; } };
  const driver = createSubagentFleetDriver(port, undefined, pool);
  const policy = loadWorkerFleetPolicy();
  let finished!: () => void;
  const done = new Promise<void>(resolve => { finished = resolve; });
  const output = await withFakeModelScene(scene, async () => {
    const handle = await driver.spawn({ owner: 'fixture', goal: 'Review source', params: { staticReview: { verb: 'review', targetSha: sha } } },
      policy.drivers.subagent, row => { rows.push(row); if (row.kind === 'result') finished(); }, policy);
    await done;
    return driver.collect!(handle.ref, policy.drivers.subagent, 'done');
  });
  const events = rows.flatMap(row => {
    if (row.kind !== 'output' || row.stream !== 'stdout') return [];
    try { return [JSON.parse(row.text)]; } catch { return [{}]; }
  });
  return { reads, releases, turns: scene.requests.length, result: output.result, events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49909', title: 'L1 review releases before success and refuses non-string operations',
  async run(ctx) {
    const normal = await exercise('normal');
    const release = await exercise('release');
    const operation = await exercise('operation');
    ctx.recorder.event('review.cases', { normal, release, operation });
    const receipt = (x: typeof normal) => x.events.find(e => e.event === 'review.receipt');
    const ordinary = normal.turns === 2 && normal.releases === 1 && JSON.stringify(normal.reads) === JSON.stringify([{ operation: 'show', path: 'file.ts' }]) && normal.result?.ok === true && receipt(normal)?.reviewed === true && normal.result?.brains?.[0]?.provider === 'test-fake-llm';
    const released = release.releases === 1 && release.result?.ok === false && !release.events.some(e => e.event === 'review.receipt' && e.reviewed === true);
    const refused = operation.reads.length === 0 && operation.result?.ok === false && operation.events.some(e => e.event === 'snapshot.refused' && e.code === 'EACCES') && receipt(operation)?.reviewed === false;
    const checks: Array<[string, boolean, string, unknown]> = [
      ['C1-release', released, 'one failed result and no successful receipt after rejected release', release],
      ['C1-operation', refused, 'zero reads, EACCES and a failed receipt for [show] at ../outside', operation],
      ['E1-release', released && ordinary, 'rejected release fails without success receipt and normal show passes', { release, normal }],
      ['E1-operation', refused && ordinary, '[show] is refused without reads and normal show passes', { operation, normal }],
      ['U1', ordinary && released && refused, 'real fleet driver uses scripted fake reviewer for all three outcomes', { normal, release, operation }],
    ];
    const failures = checks.filter(([, ok]) => !ok).map(([part, , expected, seen]) => `${part}: expected ${expected}; observed ${JSON.stringify(seen)}`);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
