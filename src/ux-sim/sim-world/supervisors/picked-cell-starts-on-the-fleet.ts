// Partial safety evidence: a generic TC lease must not become a local, contractless mission.
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { ScaleOutExecutor } from '../../../kit/loop-scale-out/index.js';
import { executeLeasedCapsule } from '../../../kit/loop-scale-out/capsule-executor.js';
import { buildCapsuleDoorInvocation, createLiveCapsuleDoorRunner } from '../../../kit/loop-scale-out/capsule-executor.js';
import type { LeasedCapsule } from '../../../kit/loop-scale-out/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICKED-CELL-STARTS-ON-THE-FLEET',
  title: 'Unsafe generic TC work is refused and returned to waiting',
  async run(ctx) {
    const compiled = lintAgentDir(join(process.cwd(), 'graphs/loop-agents/tc-super-agent'), { triggersDir: join(process.cwd(), 'graphs/triggers') }).compiled;
    if (!compiled?.scale) throw Error('TC scale policy unavailable');
    const now = Date.parse('2026-12-26T17:02:00Z');
    const registry = new WorkerRegistryStore(join(ctx.universeRoot, 'workers.sqlite'), () => new Date(now));
    try {
      registry.upsertHost({ name: 'fleet-a', principal: 'fleet-a', elsEndpoint: 'http://127.0.0.1:8123', heartbeatTtlMs: 3600000 });
      const executor = new ScaleOutExecutor({ agentId: 'tc-super-agent', policy: compiled.scale, registry, now: () => now });
      executor.enqueue([{ id: 'CELL-A', cell: 'CELL-A', kind: 'generic', head: 'abcdef0123456789', enqueuedAtMs: now, estDurationMs: 60000, estCostUsd: 0 }], now);
      const [lease] = executor.dispatchTick({ hosts: [{ name: 'fleet-a', freeSlots: 1, healthy: true }], budgetGate: { authorize: () => ({ ok: true }) }, nowMs: now });
      if (!lease) throw Error('expected TC lease');
      let launches = 0; let signs = 0;
      const receipt = await executeLeasedCapsule({ executor, lease, now: () => now, ledgerPath: join(ctx.universeRoot, 'receipts.jsonl'),
        runner: { async run() { launches++; return { ok: true, exitCode: 0, summary: 'accepted' }; } },
        signSink: { signerId: 'sim', sign() { signs++; } } });
      const got = { launches, signs, committed: receipt.committed, reason: receipt.doorOutcome.reason, queued: executor.queuedItems().map(x => x.cell) };
      ctx.recorder.event('generic-refusal', got);
      const expected = { launches: 0, signs: 0, committed: false, reason: 'generic cell dispatch requires a contracted fleet goal', queued: ['CELL-A'] };
      return JSON.stringify(got) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'unsafe generic launch', diff: `expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}` };
    } finally { registry.close(); }
  },
}, {
  id: 'PICKED-CELL-FLEET-LAUNCH-EVIDENCE',
  title: 'A picked cell starts on the fleet',
  async run(ctx) {
    ctx.readProduct('src/kit/loop-scale-out/capsule-executor.ts');
    const lease: LeasedCapsule = {
      capsuleId: 'capsule-1', workerId: 'worker-1', paneId: 'pane-1', shardKey: 'CELL-A@1', generation: 1,
      host: 'worker-a', item: { id: 'CELL-A@1', kind: 'generic', cell: 'CELL-A', head: '1', enqueuedAtMs: 0, estDurationMs: 1, estCostUsd: 0 },
      startedAtMs: 0, leaseExpiresAtMs: 1000,
    };
    const refusal = await createLiveCapsuleDoorRunner().run({
      lease, signal: new AbortController().signal,
      invocation: { door: 'mission-hand', host: 'worker-a', workKind: 'generic', command: process.execPath,
        args: ['-e', "console.error('refused: contract missing'); console.error('help one'); console.error('help two'); process.exit(1)"] },
    });
    if (refusal.ok || refusal.diagnostic !== 'refused: contract missing\nhelp one\nhelp two') {
      return simWorldFailure('mission refusal diagnostic was not retained', 'mission refusal diagnostic was not retained');
    }
    const built = buildCapsuleDoorInvocation(lease);
    if (!built.ok) return simWorldFailure(`assignment refused: ${built.reason}`, `assignment refused: ${built.reason}`);
    if (!built.invocation.args.includes('--out')) return simWorldFailure('mission launch has no output destination', 'mission launch has no output destination');
    return simWorldFailure('fleet submission and cell contract remain unverified', 'fleet submission and cell contract remain unverified');
  },
}];
