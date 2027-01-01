import { describe, expect, test } from 'bun:test';
import { buildPrPassport, renderPrPassport } from './pr-passport.js';
import { runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';
import { host, POLICY } from './fixtures/fleet-batch-policy.js';
import { createChildHarnessFleetDriver } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';

describe('PR-PASSPORT worker startup envelope', () => {
  test('shares source PR handoff and overlapping batch context', () => {
    const goal = { id: 'repair', pr: 49143, files: ['src/worker/fleet-batch.ts', 'src/shared.ts'], handoffIn: 'Continue from the repair handoff.' };
    const passport = buildPrPassport(goal, [goal, { id: 'peer', files: ['src/shared.ts', 'src/peer.ts'] }], {});

    expect(passport).toEqual({
      sourcePr: 49143,
      handoff: 'Continue from the repair handoff.',
      overlapFiles: ['src/shared.ts'],
      overlapGoals: ['peer'],
    });
    expect(renderPrPassport(passport)).toContain('PR-PASSPORT (worker startup)');
    expect(renderPrPassport(passport)).toContain('source PR: #49143');
    expect(renderPrPassport(passport)).toContain('overlap files: src/shared.ts');
  });

  test('batch passes overlap and handoff into the child graph goal', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'passport-launch-'));
    try {
      let sent: Record<string, unknown> | undefined;
      const fleet: RunFleetBatchInput['fleet'] = {
        async spawn(request) {
          if (request.goal === 'first') sent = request.params as Record<string, unknown>;
          return { ok: false, refused: 'test boundary', selection: null };
        },
        async collect() { throw new Error('unexpected collect'); },
        async stop() { return { ok: true, detail: 'stopped' }; },
      };
      await runFleetBatch({ goals: [{ id: 'first', goal: 'first', files: ['src/shared.ts'] }, { id: 'peer', goal: 'second', files: ['src/shared.ts'] }],
        kind: 'child-harness', fleet, host: host(16), policy: POLICY, sleep: async () => {}, params: { handoffIn: 'Continue the repair.' } });
      expect(sent?.prPassport).toEqual({ handoff: 'Continue the repair.', overlapFiles: ['src/shared.ts'], overlapGoals: ['peer'] });
      let goal = '';
      const policy = loadWorkerFleetPolicy();
      const driver = createChildHarnessFleetDriver({
        git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
        start: (argv) => {
          goal = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
          const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
          child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
          setTimeout(() => child.emit('close', 1), 1);
          return child as unknown as ChildProcess;
        },
        rssBytes: () => null,
      }, { salvagePushPolicy: null, afterDone: null });
      const child = await driver.spawn({ goal: 'first', owner: 'test', params: { ...sent, repo, askRunId: 'ask-test' } }, policy.drivers['child-harness']!, () => {}, policy);
      expect(goal).toContain('handoff: Continue the repair.');
      expect(goal).toContain('overlap files: src/shared.ts');
      expect(goal).toContain('overlap goals: peer');
      await driver.cleanup!(child.ref, policy.drivers['child-harness']!);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('preserves the original brief when no passport facts exist', () => {
    expect(buildPrPassport({ id: 'solo', files: ['src/solo.ts'] }, [{ id: 'solo', files: ['src/solo.ts'] }], {})).toBeUndefined();
    expect(renderPrPassport(undefined)).toBe('');
  });
});
