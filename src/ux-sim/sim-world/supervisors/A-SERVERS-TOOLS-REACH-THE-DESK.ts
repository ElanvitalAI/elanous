// A-SERVERS-TOOLS-REACH-THE-DESK · the real readiness sweep, its row in the real ledger of a test universe, and the real desk; only the server's answer is ours.
// S: a scene names the programs it starts, the sweep asks every server for them, and the desk places the scene where they are. C: the sweep judged the
// answer and then dropped it: no row ever held it (01-01: 36 of 36 servers), so the desk read «missing tool: git» everywhere and 16 scenes waited up to
// five days. The earlier scenes handed the finished facts to both ends and never went through the joint. Q: does a measured program reach the desk?
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadReadinessPolicy, readinessRowOf, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, rowFor, sweepHostSync } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SERVERS-TOOLS-REACH-THE-DESK',
  title: 'The programs a server was measured to have are in its row, and a scene that names one is started there and nowhere else',
  async run(ctx) {
    const policy = loadReadinessPolicy(), ledger = join(ctx.universeRoot, 'resource-ledger.jsonl'), t0 = Date.parse('2027-01-01T01:00:00Z');
    const fact = (host: string): HostFact => ({ host, roles: ['hand'], tags: ['capability:userns'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 16, note: null, source: 'ledger' } as unknown as HostFact);
    const has: Record<string, readonly string[]> = { bare: ['python3'], ready: ['python3', 'typst'] };
    const answer = (host: string) => ['os=Linux', 'git=2.43.0', 'bun=1.3.0', ...policy.toolchainBinaries.map(t => `tool_${t}=${has[host]!.includes(t) ? 'ok' : 'missing'}`)].join('\n');
    const sweep = (host: string, at: number, before?: ReadinessRow) => rowFor(sweepHostSync({ policy, done: null, now: () => new Date(at) }, fact(host),
      () => ({ status: 0, stdout: answer(host), stderr: '', startMs: at, endMs: at })), before ? { ...fact(host), readiness: before } : undefined, policy);
    /** What the next reader finds in the ledger. */
    const kept = (host: string, at: number): ReadinessRow | undefined => readinessRowOf(foldWorld(readResourceLedger(ledger), new Date(at)).actors.find(a => a.host === host)?.meta.readiness);
    for (const host of ['bare', 'ready']) {
      recordWorldEvents([{ event: 'world-actor', at: new Date(t0).toISOString(), by: 'sim', actor: { id: `vm:${host}`, kind: 'vm', mode: 'owner', host, meta: { registryState: 'active' } } }] as Parameters<typeof recordWorldEvents>[0], ledger);
      liveWriteRows([{ host, row: sweep(host, t0)! }], ledger, new Date(t0));
    }
    const tools = (host: string) => kept(host, t0 + 1)?.toolchain?.tools;
    assert.deepEqual([tools('bare')?.python3, tools('bare')?.typst, tools('ready')?.typst, tools('ready')?.git], [true, false, true, true]);

    const kinds = loadJobKinds(), store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => t0);
    const room = (...hosts: string[]) => (): RoomHost[] => hosts.map(host => ({ host, free: 4, slotCap: 4, tags: ['capability:userns'], toolchain: kept(host, t0 + 1)?.toolchain?.tools }));
    submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'graph', scene: 'WEAVE-TEMPLATE-MD-OUTPUTS', pr: '101', head: 'a'.repeat(40) } }, t0);
    const turn = (at: number, ...hosts: string[]) => dispatchOnce(store, kinds, { nowMs: at, runnerHost: 'hq', room: room(...hosts), launch: () => 1, alive: () => true, kill: () => {}, sceneTools: () => ['typst'] });
    const first = turn(t0 + 1, 'bare'), second = turn(t0 + 2, 'bare', 'ready');
    assert.match(first.waiting?.[0]?.why ?? '', /missing tool: typst/); assert.equal(first.launched.length, 0);
    assert.deepEqual(second.launched.map(l => l.host), ['ready']);

    // The same answer a minute later writes no row. A program that is there now is written at once, not at half the row's age.
    const before = kept('bare', t0 + 1)!;
    assert.equal(sweep('bare', t0 + 60_000, before), null);
    has.bare = ['python3', 'typst'];
    assert.equal(sweep('bare', t0 + 60_000, before)?.toolchain?.tools.typst, true);
    ctx.recorder.event('tools.at.the.desk', { bare: tools('bare')?.typst, ready: tools('ready')?.typst, placed: second.launched.map(l => l.host) });
    return { ok: true };
  },
}];
