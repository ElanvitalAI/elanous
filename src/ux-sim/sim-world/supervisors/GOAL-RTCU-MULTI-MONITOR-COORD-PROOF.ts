import { deepStrictEqual } from 'node:assert';
import { macGateBackend, type HandDisplay, type HelperApplyCommand } from '../../../../apps/desktop/src/computer-use-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Synthetic OS facts at the real execution gate; no OS input or child processes. */
export async function monitorScene() {
  const displays: HandDisplay[] = [
    { id: 1, origin: [0, 0], width_pt: 1920, height_pt: 1080, scale: 1 },
    { id: 2, origin: [-1440, -200], width_pt: 1440, height_pt: 900, scale: 2 },
  ];
  const applied: HelperApplyCommand[] = [];
  const events: string[] = [];
  const backend = macGateBackend({
    async refresh() { return { app: 'FixtureApp', pid: 1, startedAt: 'fixture', windows: [[-1440, -200, 1440, 900]], frontmost: true, displays }; },
    async apply(cmd) { applied.push(cmd); return { status: 'applied', retry: false, via: 'synthetic', posted: 1 }; },
  }, { gate: () => ({ open: true, reason: 'synthetic execution gate' }), record: kind => events.push(kind) });
  const run = (id: number | undefined, x: number, y: number, line = 'click') => backend.apply({
    cmdId: 'pointer', targetApp: 'FixtureApp', mode: 'background', verb: line.split(' ')[0]!, line,
    target: { x, y, ...(id === undefined ? {} : { display: id }) },
  }, new AbortController().signal);
  deepStrictEqual(await run(2, 400, 600), { applied: true, started: true });
  deepStrictEqual(applied.pop(), { verb: 'click', mode: 'background', x: -1240, y: 100 });
  await run(1, 400, 600);
  deepStrictEqual(applied.pop(), { verb: 'click', mode: 'background', x: 400, y: 600 });
  await run(undefined, -1240, 100);
  deepStrictEqual(applied.pop(), { verb: 'click', mode: 'background', x: -1240, y: 100 });
  await run(2, 400, 600, 'drag 800 1000');
  deepStrictEqual(applied.pop(), { verb: 'drag', mode: 'background', x: -1240, y: 100, x2: -1040, y2: 300 });
  // Fresh topology, not a cached origin. Same pixels after moving monitor 2 to the right.
  displays[1]!.origin = [1920, 0];
  await run(2, 400, 600);
  deepStrictEqual(applied.pop(), { verb: 'click', mode: 'background', x: 2120, y: 300 });
  for (const [id, x, y] of [[3, 1, 1], [2, -1, 1], [2, 2880, 1], [2, 1, 1800]]) {
    deepStrictEqual(await run(id, x!, y!), { applied: false, started: false, reason: 'no_frame_mapping' });
  }
  displays[1]!.scale = 0;
  deepStrictEqual(await run(2, 1, 1), { applied: false, started: false, reason: 'no_frame_mapping' });
  deepStrictEqual(applied.length, 0);
  deepStrictEqual(events.filter(e => e === 'hand.coordinates.normalized').length, 4);
  // A topology read yields: a stop or closed execution gate during it must win.
  for (const stop of ['abort', 'gate'] as const) {
    const controller = new AbortController();
    let open = true;
    const stopped = macGateBackend({
      async refresh() {
        if (stop === 'abort') controller.abort(); else open = false;
        return { app: 'FixtureApp', pid: 1, startedAt: 'fixture', windows: [], frontmost: true, displays: [displays[0]!] };
      },
      async apply(cmd) { applied.push(cmd); return { status: 'applied', retry: false }; },
    }, { gate: () => ({ open, reason: 'closed' }) });
    deepStrictEqual(await stopped.apply({ cmdId: 'stop', targetApp: 'FixtureApp', mode: 'background',
      line: 'click', verb: 'click', target: { display: 1, x: 1, y: 1 } }, controller.signal),
    { applied: false, started: false, reason: stop === 'abort' ? 'aborted' : 'closed' });
    deepStrictEqual(applied.length, 0);
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-RTCU-MULTI-MONITOR-COORD-PROOF',
  title: 'Monitor 2 native pixels normalize to global points before input',
  async run(ctx) {
    try {
      await monitorScene();
      ctx.recorder.event('rtcu.multi-monitor.proof', { normalized: true, processLifecycle: 'n/a: no child process' });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'monitor-coordinate-mismatch'); }
  },
}];
