import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { handLeaseScene } from './GOAL-RTCU-HAND-SESSION-LEASE-PROOF.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';

test('real native host rejects a concurrent grab and holds ownership through cleanup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-lease-'));
  const events: string[] = [];
  try {
    expect(await handLeaseScene(root, kind => events.push(kind))).toEqual({ ok: true });
    expect(events).toContain('hand.lease.refused');
    expect(events).toContain('hand.lease.proof');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mutation RED: bypassing shared ownership allows the competing grab', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-lease-mutation-'));
  let instance = 0;
  try {
    await expect(handLeaseScene(root, () => {}, options => {
      const host = createNativeComputerUseHost(options);
      return { ...host, bind: (request, signal, execution) => createNativeComputerUseHost({
        ...options, leaseRoot: join(root, String(instance++)),
      }).bind(request, signal, execution) };
    })).rejects.toThrow('Concurrent grab was not refused');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('abort releases the hand after cleanup; failed cleanup keeps competing hands out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-lease-abort-'));
  const fake = fakeBrain();
  const controller = new AbortController();
  const request = { data: { mode: 'background' } };
  let released!: () => void;
  const done = new Promise<void>(resolve => { released = resolve; });
  const options = {
    gateway: fake.host.gateway, policy: fake.host.policy, leaseRoot: root,
    brain: async () => fake.session, ledger: { append() {} },
    backend: { platform: 'synthetic' as const, apply: async () => ({ applied: true }) },
    record: (kind: string) => { if (kind === 'hand.lease.released') released(); },
  };
  try {
    const session = await createNativeComputerUseHost(options).bind(request, controller.signal);
    controller.abort();
    await done;
    await expect(session.execute({}, new AbortController().signal)).rejects.toThrow('no longer held');
    const broken = createNativeComputerUseHost({ ...options, backend: { ...options.backend,
      release: async (): Promise<string[]> => { throw new Error('synthetic release failure'); },
    } });
    const held = await broken.bind(request, new AbortController().signal);
    await expect(held.close()).rejects.toThrow('synthetic release failure');
    await expect(createNativeComputerUseHost(options).bind(request, new AbortController().signal))
      .rejects.toThrow('Screen control is busy');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
