import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { createAutopilot, readAutopilotState } from '../../../session-autopilot/autopilot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GOAL-CLEAR-AND-CROWN-GOAL-SWITCH-PROOF',
  title: 'Goal clear persists and crown goal switch controls both mail entry paths',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'goal-clear-proof-'));
    const previous = process.env.ELANOUS_STATE_DIR;
    const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
    try {
      const clearDir = join(root, 'clear'); mkdirSync(clearDir, { recursive: true });
      const clearFile = join(clearDir, 'state.json');
      const clearPilot = createAutopilot({ file: clearFile, now: () => 1795582800000, coordinator: true });
      clearPilot.refresh();
      const clearMail = { msgId: 100, sender: 'OP', goal: 'clear this goal' };
      check(clearPilot.observeMail([clearMail]), 'initial goal not applied');
      writeFileSync(join(clearDir, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
      const goalId = readAutopilotState(clearFile)!.firstClass!.at(-1)!.id;
      const run = await mockSeatPtySequence({
        executable: process.execPath,
        args: [join(import.meta.dir, '../../../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root: clearDir, rows: 30, cols: 110, exitTimeoutMs: 10_000,
        env: { ELANOUS_SESSION_ROOT: join(clearDir, 'sessions'), ELANOUS_AUTOPILOT_STATE_FILE: clearFile,
          ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1' },
        ready: { label: 'boot', timeoutMs: 20_000, until: s => s.includes('elanous') && s.includes('Enter send') },
        steps: [{ label: 'clear goal', text: '/goal clear',
          until: () => readAutopilotState(clearFile)?.closedFirstClass?.includes(goalId) === true }],
      });
      check(run.exitCode === 0, 'TUI clear process failed');
      clearPilot.refresh();
      check(!clearPilot.state().goal, 'TUI clear did not update state');
      const reopened = createAutopilot({ file: clearFile, now: () => 1795582800000, coordinator: true });
      reopened.refresh();
      check(!reopened.state().goal, 'cleared goal resurrected');
      check(!reopened.observeMail([clearMail]), 'cleared goal replayed');
      ctx.recorder.event('goal.clear-result', { processExit: run.exitCode, goalId, diskGoal: readAutopilotState(clearFile)?.goal ?? null, replayApplied: false });

      // Block the atomic state writer's temporary path, without relying on OS permissions.
      // Observe the failure signal, live state and disk state, then recreate the controller.
      const failDir = join(root, 'write-failure'); mkdirSync(failDir, { recursive: true });
      const failFile = join(failDir, 'state.json');
      const failures: string[] = [];
      const failing = createAutopilot({ file: failFile, now: () => 1795582800000, coordinator: true,
        log: event => failures.push(event) });
      failing.refresh();
      const failureMail = { msgId: 300, sender: 'OP', goal: 'write failure goal' };
      mkdirSync(`${failFile}.${process.pid}.tmp`);
      check(failing.observeMail([failureMail]), 'failure injection did not reach goal write');
      check(failures.includes('persist-failed'), 'state write failure was not reported');
      check(!failing.state().goal, 'failed write unexpectedly left goal in memory');
      check(!readAutopilotState(failFile)?.goal, 'failed write unexpectedly persisted goal');
      const afterFailure = createAutopilot({ file: failFile, now: () => 1795582800000, coordinator: true });
      afterFailure.refresh();
      check(!afterFailure.state().goal, 'failed write unexpectedly survived restart');
      ctx.recorder.event('goal.state-write-failure', { reported: true, memoryGoal: failing.state().goal,
        diskGoal: readAutopilotState(failFile)?.goal ?? null, restartedGoal: afterFailure.state().goal ?? null });

      const dir = join(root, 'pilot'); mkdirSync(dir, { recursive: true });
      const file = join(dir, 'state.json'), config = join(dir, 'crown-goal-config.json');
      const makePilot = () => createAutopilot({ file, now: () => 1795582800000, coordinator: true });
      const pilot = makePilot(); pilot.refresh();
      const structured = { msgId: 201, sender: 'OP', crownDirective: '778', goal: 'structured crown goal' };
      const legacy = { msgId: 202, crownDirective: '779', text: '[from OPC · request · crown]\nmsg:202 · legacy crown goal' };
      writeFileSync(config, '{"autoApply":false}');
      check(!pilot.observeMail([structured, legacy]), 'disabled switch applied a crown goal');
      check(!pilot.state().goal && !(readAutopilotState(file)?.firstClass?.length), 'disabled goal persisted');
      const restarted = makePilot(); restarted.refresh();
      check(!restarted.observeMail([structured, legacy]), 'disabled switch lost on restart');
      // A separate process, not merely a new controller, reads both persisted decisions.
      const modulePath = join(import.meta.dir, '../../../session-autopilot/autopilot.ts');
      const code = `import { createAutopilot, readAutopilotState } from ${JSON.stringify(modulePath)};
        const clearFile = ${JSON.stringify(clearFile)}, file = ${JSON.stringify(file)};
        const start = f => { const p = createAutopilot({file:f, now:()=>1795582800000, coordinator:true}); p.refresh(); return p; };
        const c = start(clearFile), p = start(file);
        console.log(JSON.stringify({pid:process.pid, clearGoal:c.state().goal ?? null, clearReplay:c.observeMail([${JSON.stringify(clearMail)}]), closed:readAutopilotState(clearFile)?.closedFirstClass ?? [], switchApplied:p.observeMail(${JSON.stringify([structured, legacy])}), switchGoal:p.state().goal ?? null}));`;
      const child = Bun.spawnSync([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
      check(child.exitCode === 0, `restart process failed: ${child.stderr.toString()}`);
      const observation = JSON.parse(child.stdout.toString());
      check(observation.pid !== process.pid && observation.clearGoal === null && observation.clearReplay === false && observation.closed.includes(goalId), 'clear did not survive process restart');
      check(observation.switchApplied === false && observation.switchGoal === null, 'disabled switch did not survive process restart');
      ctx.recorder.event('goal.process-restart', observation);
      writeFileSync(config, 'invalid');
      check(!restarted.observeMail([structured, legacy]), 'invalid switch did not fail closed');
      writeFileSync(config, '{"autoApply":true}');
      check(restarted.observeMail([structured]), 'enabled structured mail not applied');
      check(restarted.state().goal === '[지시] structured crown goal', 'structured goal mismatch');
      check(!restarted.observeMail([structured]), 'structured replay changed goal');
      const legacyDir = join(root, 'legacy'); mkdirSync(legacyDir, { recursive: true });
      writeFileSync(join(legacyDir, 'crown-goal-config.json'), '{"autoApply":true}');
      const legacyPilot = createAutopilot({ file: join(legacyDir, 'state.json'), now: () => 1795582800000, coordinator: true });
      legacyPilot.refresh();
      legacyPilot.set({ on: true }, 'slash');
      check(legacyPilot.observeMail([legacy]), 'enabled legacy mail not applied');
      check(legacyPilot.state().goal === '[지시] legacy crown goal', 'legacy goal mismatch');
      ctx.recorder.event('goal.clear-and-crown-switch', { clear: true, restart: true, disabled: true, invalid: true, structured: true, legacy: true, replay: true });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'goal clear / crown switch invariant failed', diff: String(error) }; }
    finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
