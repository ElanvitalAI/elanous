import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUT-MEASURES-CUSTOMER-PATH',
  title: 'Light gate delegates host admission to its own tool',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'cut-measure-'));
    try {
      const now = new Date('2026-12-23T12:00:00Z');
      const version = '0.4.25';
      const options = { instanceRoot: root, railHqHost: null, pregateHosts: ['fixture-rejected'] };
      createRun(root, { version, quick: true, clock: { rehearsalAt: '2026-12-23T10:00:00Z', cutAt: '2026-12-23T11:00:00Z', publishAt: '2026-12-23T13:00:00Z' } }, now, options);
      markDone(root, version, 'cut', 'REL', 'cut', now, options);
      markDone(root, version, 'cut-push', 'REL', 'push', now, options);
      const commands: string[] = [];
      const deps: ExecDeps = {
        stateRoot: root, now: () => now, mode: () => 'live', planOptions: options, probes: {} as ExecDeps['probes'],
        detect: async () => null,
        start: (step, cmd, log, rc) => {
          if (step.id === 'pregate') commands.push(cmd ?? '');
          writeFileSync(log, 'fixture\n'); writeFileSync(rc, '0'); return 123;
        },
        alive: () => false,
        post: () => 'fixture',
      };
      await tickRelease(version, deps);
      assert.equal(commands.length, 1);
      assert.match(commands[0]!, /pregate\.py --light /);
      assert.doesNotMatch(commands[0]!, /--host/);
      ctx.recorder.event('host-admission', { delegated: true });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
