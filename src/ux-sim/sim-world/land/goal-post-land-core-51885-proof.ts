// GOAL-POST-LAND-CORE-51885-PROOF — partitionReleaseRuns frees slot for held run with invalid receipt and no runnable work
// Changes: tests only — this SimKit scene records the regression proof; it changes no product line.
import { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerReleaseGraphCommands } from '../../../cli/release-graph-cli.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import {
  createRun,
  loadRun,
  partitionReleaseRuns,
  saveRun,
  stepsFor,
} from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function setupTwoRuns(
  root: string,
  now: Date,
  failedStep: string,
  extra: Record<string, unknown>,
) {
  const at = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();
  const old = createRun(
    root,
    { version: '0.4.25', quick: true, clock: { rehearsalAt: at(-6), cutAt: at(-2), publishAt: at(1) } },
    new Date(at(-7)),
  );
  const next = createRun(
    root,
    { version: '0.4.26', quick: true, clock: { rehearsalAt: at(-1), cutAt: at(3), publishAt: at(5) } },
    new Date(at(-1)),
  );
  const steps = stepsFor(old);
  const open = new Set<string>([failedStep]);
  for (const s of steps) {
    if (s.needs.some((n) => open.has(n))) open.add(s.id);
  }
  for (const s of steps) {
    old.steps[s.id] = {
      status: s.id === failedStep ? 'failed' : open.has(s.id) ? 'pending' : 'done',
      ...(s.id === failedStep ? extra : {}),
    } as never;
  }
  saveRun(root, old);
  mkdirSync(dirname(stageSlotsSnapshotPath(root)), { recursive: true });
  writeFileSync(
    stageSlotsSnapshotPath(root),
    JSON.stringify({ at: now.toISOString(), stages: { release: { cap: 1, hostOrder: [], why: 'sim' } } }),
  );
  return { old, next };
}

async function runRealTick(root: string, now: Date) {
  const started: string[] = [];
  const lines: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  const origExitCode = process.exitCode;
  process.stdout.write = ((chunk: string) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const program = new Command().exitOverride();
    registerReleaseGraphCommands(program.command('release'), {
      stateRoot: root,
      graphConfig: () => ({ mode: 'live', version: '0.4.26' }),
      schedule: () => null,
      heartbeat: () => {},
      exec: () => ({
        now: () => now,
        ledgerRoot: root,
        mode: () => 'live',
        detect: async () => null,
        post: () => 'msg#0',
        alive: () => true,
        start: (step: { id: string }, _cmd: string, log: string) => {
          started.push(`${log.includes('0.4.26') ? '0.4.26' : '0.4.25'} ${step.id}`);
          return 4242;
        },
      }),
    });
    await program.parseAsync(['release', 'graph', 'tick', '--json'], { from: 'user' });
  } finally {
    process.stdout.write = origWrite;
    process.exitCode = origExitCode;
  }
  const out = JSON.parse(lines.at(-1) ?? '{}') as { runs?: Array<{ version: string }> };
  return {
    versions: (out.runs ?? []).map((r) => r.version).sort(),
    started,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-51885-PROOF',
    title: 'partitionReleaseRuns frees slot for held run with invalid receipt and no runnable work',
    async run(ctx) {
      const now = new Date('2026-12-23T05:00:00.000Z');

      // Case 1: 0.4.25 cut is done, Windows signing failed with invalidDesktopReceipt: true, no runnable work remains.
      const heldRoot = join(ctx.universeRoot, 'held-invalid-receipt');
      const { old: heldOld, next: heldNext } = setupTwoRuns(
        heldRoot,
        now,
        'desktop-win-sign',
        { invalidDesktopReceipt: true },
      );
      const part = partitionReleaseRuns(
        [
          { version: '0.4.25', state: heldOld },
          { version: '0.4.26', state: heldNext },
        ],
        1,
        now.getTime(),
      );
      ctx.recorder.event('partition.held_invalid_receipt', part);
      if (part.alwaysTick.join(',') !== '0.4.25' || part.admitted.join(',') !== '0.4.26' || part.waiting.length !== 0) {
        return simWorldFailure(
          `partitionReleaseRuns expected alwaysTick=[0.4.25] admitted=[0.4.26] waiting=[], got ${JSON.stringify(part)}`,
          'held-run-consumed-slot',
        );
      }

      const heldTick = await runRealTick(heldRoot, now);
      ctx.recorder.event('tick.held_invalid_receipt', heldTick);
      if (heldTick.versions.join(',') !== '0.4.25,0.4.26') {
        return simWorldFailure(
          `real tick expected runs [0.4.25,0.4.26], got ${JSON.stringify(heldTick.versions)}`,
          'next-release-not-admitted',
        );
      }
      if (!heldTick.started.some((s) => s.startsWith('0.4.26 ')) || heldTick.started.some((s) => s.startsWith('0.4.25 '))) {
        return simWorldFailure(
          `real tick expected 0.4.26 started and 0.4.25 idle, got ${JSON.stringify(heldTick.started)}`,
          'wrong-run-started',
        );
      }
      if (loadRun(heldRoot, '0.4.25')?.done ?? false) {
        return simWorldFailure('0.4.25 should remain done=false while held by invalid receipt', 'held-run-marked-done');
      }

      // Case 2 (edge): 0.4.25 has deferred Mac failure so desktop-win-sign can still run -> keeps the single slot.
      const keptRoot = join(ctx.universeRoot, 'deferred-mac-keeps-slot');
      setupTwoRuns(keptRoot, now, 'desktop-build', { deferredMacFailure: { reason: 'scene' } });
      const keptTick = await runRealTick(keptRoot, now);
      ctx.recorder.event('tick.deferred_mac_keeps_slot', keptTick);
      if (keptTick.versions.join(',') !== '0.4.25' || keptTick.started.some((s) => s.startsWith('0.4.26 '))) {
        return simWorldFailure(
          `deferred Mac failure should keep slot on 0.4.25, got ${JSON.stringify(keptTick)}`,
          'deferred-mac-lost-slot',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, timeMs: 10 });
      return { ok: true };
    },
  },
];
