import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import type { CopilotEvent } from '../../../copilot/events.js';
import { createSimWorld, type SimGoal } from '../copilot/copilot-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APP-LIST-IS-LOCKED',
    title: 'Copilot verify blocks an open customer list in round 1 and passes only after locking in round 2',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'open-list-'));
      try {
        const goal: SimGoal = {
          id: 'open-list',
          goal: 'Make a booking page app in server.ts with /admin.',
          files: {},
          clarify: {
            deliverable: 'server.ts',
            questions: [],
            constraints: [],
            doneWhen: [{ id: 'srv', kind: 'file', path: 'server.ts' }],
          },
          plan: {
            parts: [{ id: 'app', kind: 'code', brief: 'Write server.ts', checks: ['srv'] }],
          },
          judge: {},
          correct: {},
          flawed: {},
        };
        const policy = loadCopilotPolicy();
        const world = createSimWorld(root, goal, policy);
        const events: CopilotEvent[] = [];
        let attempts = 0;

        const out = await runCopilotGoal(
          { goal: goal.goal, workdir: world.dir, mode: 'auto' },
          {
            ...world.ports,
            runPart: async (req, emit) => {
              attempts += 1;
              const locked = attempts >= 2;
              writeFileSync(
                join(req.workdir, 'server.ts'),
                locked ? '// locked\nexport const locked = true;\n' : '// open\nexport const locked = false;\n',
              );
              emit({ kind: 'output', stream: 'stdout', text: locked ? 'locked /admin' : 'made server.ts' });
              return { ended: 'ok', via: req.via, text: 'done', turns: 1, asks: [], session: req.part.id };
            },
            openList: async () => (attempts === 1 ? { state: 'open', at: ['/admin'] } : { state: 'locked' }),
          },
          { stateRoot: join(root, 'state'), runId: 'app-list-is-locked', onEvent: (e) => events.push(e) },
        );

        const verifies = events.filter((e) => e.type === 'verify').map((e) => e.pass);
        const steeredWithRepair = events.some(
          (e) =>
            e.type === 'pane-message' &&
            e.kind === 'steer' &&
            e.text.includes('names and phone numbers can be read by anybody at /admin'),
        );
        const evidence = { terminal: out.terminal, rounds: out.rounds, verifies, steeredWithRepair };
        ctx.recorder.event('works.open-list', evidence);

        const ok =
          out.terminal === 'done' &&
          out.rounds === 2 &&
          JSON.stringify(verifies) === '[false,true]' &&
          steeredWithRepair;
        return ok ? { ok: true } : simWorldFailure(JSON.stringify(evidence));
      } catch (error) {
        return simWorldFailure(String(error));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
