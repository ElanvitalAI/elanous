import { deepStrictEqual } from 'node:assert';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopHand, type TargetBinding } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-MULTI-MONITOR-COORD',
  title: 'Monitor 2 coordinates retain their desktop origin',
  async run(ctx) {
    // Only the OS device is fake: the shipped gate refreshes its topology and delivers input.
    const topology = join(ctx.universeRoot, 'display-topology.json');
    const delivery = join(ctx.universeRoot, 'native-input.json');
    const binding: TargetBinding = {
      app: 'FixtureApp', pid: 1, startedAt: 'fixture', frontmost: true, windows: [],
      displays: [
        { id: 1, origin: [0, 0], width_pt: 1920, height_pt: 1080, scale: 1 },
        { id: 2, origin: [1920, 120], width_pt: 1440, height_pt: 900, scale: 2 },
      ],
    };
    let deliveries = 0;
    const { macGateBackend } = await desktopHand();
    const backend = macGateBackend({
      async refresh() { return JSON.parse(await readFile(topology, 'utf8')) as TargetBinding; },
      async apply(command) {
        deliveries++;
        await writeFile(delivery, JSON.stringify(command));
        return { status: 'applied', retry: false, via: 'synthetic', posted: 1 };
      },
    }, { gate: () => ({ open: true, reason: 'synthetic gate' }),
      record: (kind, data) => ctx.recorder.event(kind, data) });
    const click = (display: number, x = 400, y = 600) => backend.apply({
      cmdId: 'monitor-click', targetApp: 'FixtureApp', mode: 'background', verb: 'click', line: 'click',
      target: { display, x, y },
    }, new AbortController().signal);
    try {
      await writeFile(topology, JSON.stringify(binding));
      deepStrictEqual(await click(2), { applied: true, started: true });
      deepStrictEqual(JSON.parse(await readFile(delivery, 'utf8')),
        { verb: 'click', mode: 'background', x: 2120, y: 420 });
      // Same pixels on monitor 1 must produce a different desktop point.
      deepStrictEqual(await click(1), { applied: true, started: true });
      deepStrictEqual(JSON.parse(await readFile(delivery, 'utf8')),
        { verb: 'click', mode: 'background', x: 400, y: 600 });
      // Refresh the actual fake device; stale/cached origins cannot pass this check.
      binding.displays![1]!.origin = [-1440, -900];
      await writeFile(topology, JSON.stringify(binding));
      deepStrictEqual(await click(2), { applied: true, started: true });
      deepStrictEqual(JSON.parse(await readFile(delivery, 'utf8')),
        { verb: 'click', mode: 'background', x: -1240, y: -600 });
      deepStrictEqual(await click(3), { applied: false, started: false, reason: 'no_frame_mapping' });
      deepStrictEqual(await click(2, 2880, 600), { applied: false, started: false, reason: 'no_frame_mapping' });
      deepStrictEqual(deliveries, 3);
      ctx.recorder.event('rtcu.multi-monitor.proof', { deliveries, topologyRefreshed: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'monitor-coordinate-mismatch');
    }
  },
}];
