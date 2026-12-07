import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAgyAcpMission } from '../../../agent-mission/agy-acp-mission.js';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import type { SimWorldScenario } from '../types.js';

const missionBudgetMs = 70_000; // AGY-MISSION-DIRECTIVE-PROMPT done-when

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGY-MISSION-DIRECTIVE-PROMPT',
  title: 'Agy submits one result and ends the mission without a self-check',
  async run(ctx) {
    const root = ctx.universeRoot;
    const store = createMissionOutStore(root);
    const task = 'Report the result of 2 + 2.';
    const answer = '4';
    for (const attempt of ['first', 'repeat']) {
      const record = store.create({
        agent: 'agy', cwd: root, prompt: task,
        outputPath: join(root, `${attempt}.tmp`), targetOutputPath: join(root, `${attempt}.txt`),
      });
      // Scripted ACP timestamps exercise the acceptance criteria without provider wall time.
      let elapsedMs = 0;
      let turns = 0;
      let postCompletionChecks = 0;
      ctx.recorder.event('agy.mission.started', { attempt, elapsedMs, synthetic: true });
      await runMissionOutWorker(root, record.missionId, (mission, prompt) =>
        runAgyAcpMission(root, mission, prompt, {
          async runTurn(opts) {
            turns += 1;
            const directive = opts.prompt.split('\n', 1)[0];
            if (!directive?.startsWith('Directive:') ||
                !directive.includes(JSON.stringify(mission.outputPath)) ||
                !directive.endsWith('end the turn immediately.') ||
                !opts.prompt.endsWith(`\n\n${task}`) ||
                opts.prompt.includes('--done')) {
              return { ok: false, text: '', stopReason: 'invalid synthetic mission prompt', allowed: 0, denied: 0, durationMs: elapsedMs };
            }
            elapsedMs += 65_000;
            writeFileSync(mission.outputPath, answer);
            ctx.recorder.event('agy.output.written', { attempt, elapsedMs });
            if (opts.prompt.includes('mission status')) {
              postCompletionChecks += 1;
              ctx.recorder.event('agy.post-completion-check', { attempt, elapsedMs });
            }
            elapsedMs += 1_000;
            opts.emit('turn.terminal', { stopReason: 'end_turn' });
            return { ok: true, text: '', stopReason: 'end_turn', allowed: 1, denied: 0, durationMs: elapsedMs };
          },
        }));
      const completed = store.read(record.missionId);
      const finalReplies = store.replies(record.missionId).filter((event) => event.done).length;
      ctx.recorder.event('agy.mission.done-when', {
        attempt, elapsedMs, postCompletionChecks, turns, finalReplies, status: completed?.status, synthetic: true,
      });
      if (completed?.status !== 'completed' || completed.result !== answer ||
          readFileSync(record.targetOutputPath, 'utf8') !== answer || finalReplies !== 1 ||
          turns !== 1 || elapsedMs > missionBudgetMs || postCompletionChecks !== 0) {
        return { ok: false, diff: `${attempt}: status=${completed?.status}, turns=${turns}, finalReplies=${finalReplies}, elapsedMs=${elapsedMs}, postCompletionChecks=${postCompletionChecks}` };
      }
    }
    return { ok: true };
  },
}];
