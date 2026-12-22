import { join } from 'node:path';
import { createNativeComputerUseHost, type NativeHostOptions } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

type Factory = typeof createNativeComputerUseHost;
export async function handLeaseScene(root: string, event: NonNullable<NativeHostOptions['record']>, factory: Factory = createNativeComputerUseHost) {
  const fake = fakeBrain();
  const signal = new AbortController().signal;
  const request = { type: 'session.create', data: { mode: 'drive', target_app: fake.session.targetApp } };
  let unblock!: () => void;
  const starting = new Promise<void>(resolve => { unblock = resolve; });
  let entered!: () => void;
  const binding = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const releasing = new Promise<void>(resolve => { release = resolve; });
  let binds = 0;
  const options: NativeHostOptions = {
    gateway: fake.host.gateway, policy: fake.host.policy, leaseRoot: join(root, 'screen'), record: event,
    backend: { platform: 'synthetic', apply: async () => ({ applied: true }), release: async () => { await releasing; return []; } },
    ledger: { append() {} },
    brain: async () => { binds++; entered(); await starting; return fake.session; },
  };
  const owner = factory(options).bind(request, signal);
  await binding;
  const contender = factory({ ...options, brain: async () => { binds++; return fake.session; } });
  const attempt = async () => {
    try { return await contender.bind(request, signal); } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('Screen control is busy')) throw error;
      return null;
    }
  };
  let unexpected: Awaited<ReturnType<typeof contender.bind>> | null = null;
  try {
    unexpected = await attempt();
    if (unexpected || binds !== 1) throw new Error('Concurrent grab was not refused before brain binding');
    unblock();
    const session = await owner;
    const closing = session.close();
    unexpected = await attempt();
    if (unexpected) throw new Error('Lease released before key cleanup finished');
    release();
    await closing;
    const next = await contender.bind(request, signal);
    await session.close(); // stale close must not release the next owner's lease
    unexpected = await attempt();
    if (unexpected) throw new Error('Old session released a new owner');
    await next.close();
    const failed = factory({ ...options, brain: async () => { throw new Error('synthetic startup failure'); } });
    try { await failed.bind(request, signal); throw new Error('Startup unexpectedly succeeded'); }
    catch (error) { if (!(error instanceof Error) || error.message !== 'synthetic startup failure') throw error; }
    const recovered = await contender.bind(request, signal);
    await recovered.close();
    event('hand.lease.proof', { concurrentGrabRefused: true, startupRecovered: true, cleanupHeld: true });
    return { ok: true as const };
  } finally {
    unblock(); release();
    await unexpected?.close();
    await (await owner).close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-HAND-SESSION-LEASE-PROOF',
  title: 'Concurrent screen grabs are refused until the owning hand finishes cleanup',
  async run(ctx) {
    try { return await handLeaseScene(ctx.universeRoot, (kind, data) => ctx.recorder.event(kind, data)); }
    catch (error) { return { ok: false, reason: 'Screen hand lease proof failed', diff: String(error) }; }
  },
}];
