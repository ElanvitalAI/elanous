import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { newCopilotState, runCheck, runCopilotGoal } from '../../../copilot/graph.js';
import { createSimWorld, type SimGoal } from '../copilot/copilot-world.js';
import type { SimWorldScenario } from '../types.js';

const GOAL: SimGoal = {
  id: 'JUDGE-FOLDER',
  goal: '모임 신청 받는 페이지 만들어 줘',
  files: {},
  clarify: {
    deliverable: 'RSVP page under src',
    constraints: ['single page'],
    questions: [],
    doneWhen: [
      { id: 'c1', kind: 'judge', question: 'Does src implement an RSVP form with name and submit?', paths: ['src'] },
    ],
  },
  plan: {
    parts: [
      { id: 'p1', title: 'Build RSVP page', kind: 'code', brief: 'Create src/page.tsx with name input and submit button.', dependsOn: [], checks: ['c1'] },
    ],
  },
  judge: {
    'Does src implement an RSVP form with name and submit?': ['src/page.tsx', 'RSVP', 'submit'],
  },
  correct: {
    p1: {
      'src/page.tsx': 'export function Page() { return "<form><h1>RSVP</h1><input name=name /><button>submit</button></form>"; }\n',
      'src/styles.css': 'body { font-family: sans-serif; }\n',
    },
  },
  flawed: {
    p1: { 'src/page.tsx': 'export function Page() { return "<div>todo</div>"; }\n' },
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-JUDGE-READS-A-FOLDER',
  title: 'A judge check that names a folder reads the text files in it and ends done in round 1',
  async run(ctx) {
    try {
      const policy = loadCopilotPolicy();
      const root = mkdtempSync(join(ctx.universeRoot, 'copilot-judge-folder-'));
      const world = createSimWorld(root, GOAL, policy);
      mkdirSync(join(world.dir, 'src'), { recursive: true });
      const st = newCopilotState();
      const out = await runCopilotGoal(
        { goal: GOAL.goal, workdir: world.dir, mode: 'elanous' },
        world.ports,
        { stateRoot: join(root, 'state'), runId: 'copilot-judge-folder', state: st },
      );
      ctx.recorder.event('copilot.outcome', { terminal: out.terminal, round: st.round, path: out.path });
      if (out.terminal !== 'done') return { ok: false, diff: `expected terminal done, got ${out.terminal} (${out.summary})` };
      if (st.round !== 1) return { ok: false, diff: `expected round 1, got ${st.round}` };
      if (out.humanAsks !== 0) return { ok: false, diff: `expected 0 human asks, got ${out.humanAsks}` };

      // Edge E1: a path that is neither a file nor a folder with files stays missing
      const emptyDir = join(world.dir, 'empty-dir');
      mkdirSync(emptyDir, { recursive: true });
      const missingRes = await runCheck({ id: 'e1', kind: 'judge', question: 'ok?', paths: ['empty-dir'] }, world.dir, world.ports);
      if (missingRes.ok || missingRes.detail !== 'missing empty-dir') {
        return { ok: false, diff: `expected missing empty-dir, got ${JSON.stringify(missingRes)}` };
      }
      return { ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, diff: reason };
    }
  },
}];
