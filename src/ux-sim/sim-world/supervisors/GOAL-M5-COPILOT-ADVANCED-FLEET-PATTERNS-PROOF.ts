import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import type { CopilotEvent } from '../../../copilot/events.js';
import { createSimWorld, type SimGoal } from '../copilot/copilot-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Real graph + folder checks; only brain/worker responses are synthetic. No subprocess lifecycle changes.
export const simWorldScenarios: readonly SimWorldScenario[] = (['map-reduce', 'competition', 'validator'] as const).map((pattern) => ({
  id: `M5-COPILOT-ADVANCED-FLEET-PATTERNS-${pattern}`,
  title: `Copilot ${pattern}: dependency handoff and artifact verification`,
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'fleet-'));
    try {
      const workers = pattern === 'validator' ? ['a'] : ['a', 'b'];
      const expected = pattern === 'map-reduce' ? 'total=12' : pattern === 'competition' ? 'winner=b score=9' : 'validated=3';
      const goal: SimGoal = {
        id: pattern, goal: `Use ${pattern} to process the inputs and write result.txt with evidence.`, files: {},
        clarify: { deliverable: 'result.txt', questions: [], constraints: [], doneWhen: [
          { id: 'result', kind: 'file', path: 'result.txt', contains: expected },
        ] },
        // Deliberately put finalizer first and omit dependencies: the live compiler must supply the barrier.
        plan: { fleet: { pattern, finalizer: 'finish' }, parts: [
          { id: 'finish', kind: 'data', brief: 'Read worker files and write result.txt.', checks: ['result'] },
          ...workers.map((id) => ({ id, kind: 'data', brief: `Write ${id}.txt with its score.`, checks: [] })),
        ] }, judge: {}, correct: {}, flawed: {},
      };
      const policy = loadCopilotPolicy();
      const world = createSimWorld(root, goal, policy);
      const events: CopilotEvent[] = [];
      const order: string[] = [];
      let finalizerAttempts = 0;
      const out = await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode: 'auto' }, {
        ...world.ports,
        runPart: async (req, emit) => {
          order.push(req.part.id);
          if (req.part.id !== 'finish') {
            writeFileSync(join(req.workdir, `${req.part.id}.txt`), req.part.id === 'a' ? '3' : '9');
          } else {
            finalizerAttempts++;
            const scores = workers.map((id) => Number(readFileSync(join(req.workdir, `${id}.txt`), 'utf8')));
            if (!req.brief.includes(`Fleet ${pattern}:`) || !workers.every((id) => req.brief.includes(`${id}.txt`))) {
              throw new Error('missing fleet instruction or artifact handoff');
            }
            const value = pattern === 'map-reduce' ? `total=${scores.reduce((a, b) => a + b, 0)}`
              : pattern === 'competition' ? `winner=${workers[scores.indexOf(Math.max(...scores))]} score=${Math.max(...scores)}`
              : `validated=${scores[0]}`;
            // A false success claim must fail verification and steer just the finalizer to repair its evidence.
            writeFileSync(join(req.workdir, 'result.txt'), finalizerAttempts === 1 ? 'done (unsupported)' : value);
          }
          emit({ kind: 'output', stream: 'stdout', text: 'done' });
          return { ended: 'ok', via: req.via, text: 'done', turns: 1, asks: [], session: req.part.id };
        },
      }, { stateRoot: join(root, 'state'), runId: `fleet-${pattern}`, onEvent: (e) => events.push(e) });
      const verifies = events.filter((e) => e.type === 'verify').map((e) => e.pass);
      const evidence = {
        terminal: out.terminal, order, verifies, result: readFileSync(join(world.dir, 'result.txt'), 'utf8'),
        steer: events.some((e) => e.type === 'pane-message' && e.kind === 'steer' && e.text.includes('did not meet: result:')),
      };
      ctx.recorder.event('copilot.fleet', evidence);
      const ok = out.terminal === 'done' && evidence.result === expected && evidence.steer
        && JSON.stringify(order) === JSON.stringify([...workers, 'finish', 'finish'])
        && JSON.stringify(verifies) === '[false,true]';
      return ok ? { ok: true } : simWorldFailure(JSON.stringify(evidence));
    } catch (error) { return simWorldFailure(String(error)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
