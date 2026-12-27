// CORE-FINDINGS-GOAL-CLEARED-WHEN-OFF — Cleared goal is removed from persisted and displayed state when autopilot is off or on hold
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { createAutopilot, readAutopilotState } from '../../../session-autopilot/autopilot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = 1795582800000;

async function verifyClearInMode(
  root: string,
  mode: 'off' | 'hold',
  msgId: number,
  goalHeadline: string,
): Promise<{
  mode: 'off' | 'hold';
  goalId: string;
  diskGoalAfterClear: string | null;
  diskDerivedAfterClear: unknown;
  displayedClearedLine: boolean;
  restartedGoal: string | null;
  restartedDerived: unknown;
  restartedFeed: string | null;
  restartedStatus: string;
  replayApplied: boolean;
}> {
  const dir = join(root, mode);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'state.json');
  const mail = { msgId, sender: 'OP', goal: goalHeadline };
  const pilot = createAutopilot({ file, now: () => NOW, coordinator: true });
  pilot.refresh();
  pilot.set({ on: true }, 'slash');
  if (!pilot.observeMail([mail])) {
    throw new Error(`${mode}: initial crown mail was not applied`);
  }
  const goalId = readAutopilotState(file)?.firstClass?.at(-1)?.id;
  if (!goalId) throw new Error(`${mode}: missing firstClass goal id`);

  if (mode === 'off') {
    pilot.set({ on: false }, 'slash');
    if (pilot.state().on !== false) throw new Error('off: failed to turn autopilot off');
  } else {
    pilot.set({ on: true, hold: true }, 'slash');
    if (!pilot.state().paused?.hold) throw new Error('hold: failed to put autopilot on hold');
  }

  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }),
  );

  const run = await mockSeatPtySequence({
    executable: process.execPath,
    args: [
      join(import.meta.dir, '../../../../bin/elanous.mjs'),
      '--test={root}',
      '--config-dir',
      '{root}',
      '--test-state-dir',
      '{root}',
      '--tui',
      'next',
    ],
    root: dir,
    rows: 30,
    cols: 110,
    exitTimeoutMs: 10_000,
    env: {
      ELANOUS_SESSION_ROOT: join(dir, 'sessions'),
      ELANOUS_AUTOPILOT_STATE_FILE: file,
      ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
    },
    ready: {
      label: 'boot',
      timeoutMs: 20_000,
      until: (s) => s.includes('elanous') && s.includes('Enter send'),
    },
    steps: [
      {
        label: 'clear goal',
        text: '/goal clear',
        until: (s) =>
          readAutopilotState(file)?.closedFirstClass?.includes(goalId) === true &&
          s.includes('지금 골:'),
      },
    ],
  });

  if (run.exitCode !== 0) {
    throw new Error(`${mode}: TUI /goal clear process exited with ${run.exitCode}`);
  }

  const clearFrame = run.frames.find((f) => f.label === 'clear goal')?.screen ?? '';
  const displayedClearedLine = clearFrame.includes('지금 골: (없음)');
  if (!displayedClearedLine) {
    throw new Error(`${mode}: displayed clear output kept previous goal in frame`);
  }

  const diskAfterClear = readAutopilotState(file);
  if (diskAfterClear?.goal !== undefined) {
    throw new Error(`${mode}: persisted goal remained after clear: ${diskAfterClear.goal}`);
  }
  if (diskAfterClear?.derived !== undefined) {
    throw new Error(`${mode}: persisted derived state remained after clear`);
  }

  pilot.refresh();
  const feedAfterClear = pilot.goalFeed() ?? '';
  if (pilot.state().goal !== undefined || pilot.derivedGoal() !== null || feedAfterClear.includes('🎯 지금 골:')) {
    throw new Error(`${mode}: controller state/feed retained cleared goal after refresh`);
  }

  // Verify restart in a separate process (persisted state, displayed goalFeed/statusText, replay guard).
  const modulePath = join(import.meta.dir, '../../../session-autopilot/autopilot.ts');
  const code = `import { createAutopilot, readAutopilotState } from ${JSON.stringify(modulePath)};
    const file = ${JSON.stringify(file)};
    const p = createAutopilot({ file, now: () => ${NOW}, coordinator: true });
    p.refresh();
    const disk = readAutopilotState(file);
    const replay = p.observeMail([${JSON.stringify(mail)}]);
    console.log(JSON.stringify({
      pid: process.pid,
      stateGoal: p.state().goal ?? null,
      stateDerived: p.derivedGoal(),
      goalFeed: p.goalFeed(),
      statusText: p.statusText(),
      diskGoal: disk?.goal ?? null,
      diskDerived: disk?.derived ?? null,
      closed: disk?.closedFirstClass ?? [],
      replay,
    }));`;
  const child = Bun.spawnSync([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
  if (child.exitCode !== 0) {
    throw new Error(`${mode}: restart process failed: ${child.stderr.toString()}`);
  }
  const obs = JSON.parse(child.stdout.toString()) as {
    pid: number;
    stateGoal: string | null;
    stateDerived: unknown;
    goalFeed: string | null;
    statusText: string;
    diskGoal: string | null;
    diskDerived: unknown;
    closed: string[];
    replay: boolean;
  };

  if (obs.pid === process.pid) throw new Error(`${mode}: restart did not run in a separate process`);
  if (obs.stateGoal !== null || obs.stateDerived !== null) {
    throw new Error(`${mode}: cleared goal/derived resurrected in memory on restart`);
  }
  if (obs.diskGoal !== null || obs.diskDerived !== null) {
    throw new Error(`${mode}: cleared goal/derived remained on disk on restart`);
  }
  if ((obs.goalFeed ?? '').includes('🎯 지금 골:') || obs.statusText.includes(goalHeadline)) {
    throw new Error(`${mode}: displayed goalFeed/statusText retained cleared goal on restart`);
  }
  if (!obs.closed.includes(goalId) || obs.replay !== false) {
    throw new Error(`${mode}: closedFirstClass or replay guard failed after restart`);
  }

  return {
    mode,
    goalId,
    diskGoalAfterClear: diskAfterClear?.goal ?? null,
    diskDerivedAfterClear: diskAfterClear?.derived ?? null,
    displayedClearedLine,
    restartedGoal: obs.stateGoal,
    restartedDerived: obs.stateDerived,
    restartedFeed: obs.goalFeed,
    restartedStatus: obs.statusText,
    replayApplied: obs.replay,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-GOAL-CLEARED-WHEN-OFF',
    title: 'Cleared goal is removed from persisted and displayed state when autopilot is off or on hold',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'goal-cleared-when-off-'));
      const previous = process.env.ELANOUS_STATE_DIR;
      try {
        const offResult = await verifyClearInMode(root, 'off', 5101, 'clear off goal');
        ctx.recorder.event('goal.cleared-when-off', offResult);

        const holdResult = await verifyClearInMode(root, 'hold', 5102, 'clear hold goal');
        ctx.recorder.event('goal.cleared-when-hold', holdResult);

        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('cleared goal remained when autopilot was off or on hold', String(error));
      } finally {
        if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = previous;
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
