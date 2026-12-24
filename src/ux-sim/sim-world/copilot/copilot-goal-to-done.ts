// Done-when: One goal in a plain (non-git) folder walks graphs/work/copilot-goal.yaml to `done` with no hint and no question:
//   clarify → plan (two parts, the second depends on the first) → drive → verify → done.
// Done-when: Artifacts are SHOWN — every file a part made is an `artifact-landed` event with a preview copy that exists.
// Done-when: Interactions are LOGGED — the brief to each body, the handoff from part 1 to part 2, the body's tool events and reply
//   are `pane-message` events, in order, in one stream (events.jsonl == what listeners got · every event passes the schema check).
// Done-when: Verify reads the artifacts, not the claim — the first try says «done» but convert.py misses the function: verify is red,
//   autopsy@1 routes recover, the retry is a steer that names the failed check, the second try passes.
// Done-when: Questions come once — a goal the folder cannot answer raises ONE card with every question; answered → done; silent →
//   the run ends `needs-you` with the card open (no second card, no drip).
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { copilotEventProblems, readCopilotEvents, type CopilotEvent } from '../../../copilot/events.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { newCopilotState, runCopilotGoal } from '../../../copilot/graph.js';
import type { SimWorldScenario } from '../types.js';
import { SIM_GOALS, createSimWorld, type SimGoal } from './copilot-world.js';

const ASKING: SimGoal = {
  ...SIM_GOALS[1]!, id: 'G4', goal: 'Make the landing page for the launch.', files: { 'notes.txt': 'launch soon\n' },
  clarify: { ...(SIM_GOALS[1]!.clarify as Record<string, unknown>), questions: ['Which product is launching?', 'Which date goes on the page?'] },
  correct: { p1: { 'index.html': '<!doctype html><title>Launch</title><h1>Meet Solar 1.0</h1><p>Join us on January 4 to discover our new product and meet the people behind it.</p><p>Our team will share demonstrations and answer your questions throughout the launch.</p><ul><li>Ada — lead</li><li>Lin — design</li></ul>' } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-GOAL-TO-DONE',
  title: 'One goal → artifacts shown, interactions logged, done-when verified on the files, questions asked once',
  async run(ctx) {
    const equal = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('copilot.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    try {
      const policy = loadCopilotPolicy();
      const root = mkdtempSync(join(ctx.universeRoot, 'copilot-'));
      const goal = SIM_GOALS[2]!;
      const world = createSimWorld(root, goal, policy, { flaws: { 'G3:p1:elanous': [1] } });
      const seen: CopilotEvent[] = [];
      const st = newCopilotState();
      const out = await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode: 'elanous' }, world.ports,
        { stateRoot: join(root, 'state'), runId: 'copilot-g3', onEvent: (e) => seen.push(e), state: st });
      ctx.recorder.event('copilot.outcome', { summary: out.summary, path: out.path });
      equal('terminal · asks · plain folder', [out.terminal, out.humanAsks, existsSync(join(world.dir, '.git'))], ['done', 0, false]);
      equal('graph path', out.path, ['intake', 'clarify', 'ask-route', 'plan', 'plan-check', 'assign', 'drive', 'verify', 'failure', 'autopsy', 'triage', 'next', 'assign', 'drive', 'verify', 'done']);
      const file = readCopilotEvents(join(root, 'state', 'copilot', 'copilot-g3', 'events.jsonl'));
      equal('one stream (file == listeners)', file.map((e) => e.seq), seen.map((e) => e.seq));
      equal('schema', seen.flatMap((e) => copilotEventProblems(e)), []);
      equal('seq strictly increasing from 1', seen.every((e, i) => e.seq === i + 1), true);
      const types = seen.map((e) => e.type === 'pane-message' ? `msg:${e.direction}:${e.kind}:${e.part}` : e.type === 'artifact-landed' ? `artifact:${e.artifact.path}` : e.type === 'verify' ? `verify:${e.pass}` : e.type === 'autopsy' ? `autopsy:${e.route}:${e.next}` : e.type);
      equal('event order', types, [
        'goal', 'clarified', 'plan',
        'part-assigned', 'msg:to:brief:p1', 'msg:from:tool:p1', 'msg:from:tool:p1', 'msg:from:reply:p1', 'artifact:convert.py', 'receipt',
        'part-assigned', 'msg:to:handoff:p2', 'msg:to:brief:p2', 'msg:from:tool:p2', 'msg:from:tool:p2', 'msg:from:reply:p2', 'artifact:README.md', 'receipt',
        'verify:false', 'autopsy:recover:retry',
        'part-assigned', 'msg:to:steer:p1', 'msg:from:tool:p1', 'msg:from:tool:p1', 'msg:from:reply:p1', 'artifact:convert.py', 'receipt',
        'verify:true', 'done',
      ]);
      const firstReceipt = seen.find((e) => e.type === 'receipt');
      equal('the claim said done, the receipt kept the red check', firstReceipt?.type === 'receipt' ? [firstReceipt.receipt.ended, firstReceipt.receipt.checks.map((c) => [c.check, c.ok])] : null, ['ok', [['c1', false]]]);
      const steer = seen.find((e) => e.type === 'pane-message' && e.kind === 'steer');
      equal('retry steer names the failed check', steer?.type === 'pane-message' && /did not meet: c1: convert\.py does not contain «def »/.test(steer.text), true);
      equal('retry resumes the body session', world.runParts.map((r) => [r.part, r.attempt, r.session]), [['p1', 1, null], ['p2', 1, null], ['p1', 2, 'elanous-p1']]);
      const artifacts = seen.filter((e) => e.type === 'artifact-landed');
      equal('artifacts shown with a preview copy', artifacts.map((e) => e.type === 'artifact-landed' ? [e.artifact.path, e.artifact.mime, !!e.artifact.preview && existsSync(e.artifact.preview)] : null),
        [['convert.py', 'text/x-python', true], ['README.md', 'text/markdown', true], ['convert.py', 'text/x-python', true]]);
      const previews = artifacts.map((e) => e.type === 'artifact-landed' ? readFileSync(e.artifact.preview!, 'utf8').includes('def ') : null);
      equal('a preview is the copy at that moment (round 1 shows the flawed file)', previews, [false, false, true]);
      const done = seen.at(-1);
      equal('done event', done?.type === 'done' ? [done.verdict, done.rounds, done.turns, done.humanAsks, done.artifacts] : null, ['done', 2, 6, 0, ['README.md', 'convert.py']]);
      equal('outcomes measured per body × kind', world.outcomes, [{ body: 'elanous', kind: 'code', ok: true }, { body: 'elanous', kind: 'doc', ok: true }]);

      // ask once — answered
      const askRoot = mkdtempSync(join(ctx.universeRoot, 'copilot-ask-'));
      const asked = createSimWorld(askRoot, ASKING, policy, { answer: (c) => Object.fromEntries(c.questions.map((q) => [q, 'Solar 1.0 · Jan 4'])) });
      const askEvents: CopilotEvent[] = [];
      const a = await runCopilotGoal({ goal: ASKING.goal, workdir: asked.dir, mode: 'elanous' }, asked.ports, { stateRoot: join(askRoot, 'state'), runId: 'copilot-g4', onEvent: (e) => askEvents.push(e) });
      equal('one card with every question, then done', [a.terminal, asked.cards.length, asked.cards[0]?.questions.length, a.humanAsks], ['done', 1, 2, 1]);
      equal('ask path', a.path.slice(0, 6), ['intake', 'clarify', 'ask-route', 'ask', 'clarify', 'ask-route']);
      equal('needs-you before answered', askEvents.filter((e) => e.type === 'needs-you' || e.type === 'answered').map((e) => e.type), ['needs-you', 'answered']);
      equal('answers reach the body brief', asked.runParts[0]?.brief.includes('Which product is launching? → Solar 1.0 · Jan 4'), true);

      // ask once — silent
      const silentRoot = mkdtempSync(join(ctx.universeRoot, 'copilot-silent-'));
      const silent = createSimWorld(silentRoot, ASKING, policy, {});
      const s = await runCopilotGoal({ goal: ASKING.goal, workdir: silent.dir, mode: 'elanous' }, silent.ports, { stateRoot: join(silentRoot, 'state'), runId: 'copilot-g4s' });
      equal('silent → needs-you, card open, no body ran', [s.terminal, silent.cards.length, silent.runParts.length, s.path.at(-1)], ['needs-you', 1, 0, 'needs-you']);
      return { ok: true };
    } catch (error) {
      const reason = (error as Error).message;
      return { ok: false, reason, diff: reason };
    }
  },
}];
