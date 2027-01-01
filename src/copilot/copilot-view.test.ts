// DESKTOP-COPILOT-VIEW — the view folds the conductor's OWN events (schema v1): a real run of the copilot graph over the sim world
// (two parts, a flawed first try, a steer, a pass) and an asking run (one card) are folded, never a hand-written second schema.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CopilotEvent } from './events.js';
import { loadCopilotPolicy, parseClarified } from './goal.js';
import { runCopilotGoal } from './graph.js';
import { SIM_GOALS, createSimWorld, type SimGoal } from '../ux-sim/sim-world/copilot/copilot-world.js';
import { answerNote, copilotView, memberLabel } from './copilot-view.js';

async function runGoal(goal: SimGoal, opts: Parameters<typeof createSimWorld>[3], mode = 'elanous'): Promise<CopilotEvent[]> {
  const root = mkdtempSync(join(tmpdir(), 'copilot-view-'));
  const world = createSimWorld(root, goal, loadCopilotPolicy(), opts);
  const seen: CopilotEvent[] = [];
  await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode }, world.ports, { stateRoot: join(root, 'state'), runId: `copilot-${goal.id.toLowerCase()}`, onEvent: (e) => seen.push(e) });
  return seen;
}

describe('copilotView over the conductor stream', () => {
  test('goal → done-when → plan → bodies → interactions → shelf → done', async () => {
    const events = await runGoal(SIM_GOALS[2]!, { flaws: { 'G3:p1:elanous': [1] } });
    const v = copilotView(events);
    expect(v.counts).toEqual({ folded: events.length, invalid: 0 });
    expect(v.goal?.goal).toBe(SIM_GOALS[2]!.goal);
    expect(v.goal?.git).toBe(false);
    expect(v.doneWhen.map((d) => [d.id, d.ok])).toEqual(v.doneWhen.map((d) => [d.id, true]));
    expect(v.progress.done).toBe(v.progress.total);
    expect(v.plan.map((p) => [p.id, p.body, p.status])).toEqual([['p1', 'elanous', 'done'], ['p2', 'elanous', 'done']]);
    expect(v.plan[0]!.attempt).toBe(2);
    expect(v.members.map((m) => [m.body, m.state, memberLabel(m)])).toEqual([['elanous', 'done', 'Elanous']]);
    expect(v.timeline.some((t) => t.kind === 'handoff' && t.part === 'p2')).toBe(true);
    expect(v.timeline.some((t) => t.kind === 'steer')).toBe(true);
    expect(v.timeline[0]!.seq).toBeGreaterThan(v.timeline.at(-1)!.seq);
    // one shelf row per path · the latest landing (round 2) wins
    expect(v.shelf.map((s) => s.artifact.path).sort()).toEqual(['README.md', 'convert.py']);
    const convert = v.shelf.find((s) => s.artifact.path === 'convert.py')!;
    expect(convert.seq).toBe(Math.max(...events.filter((e) => e.type === 'artifact-landed' && e.artifact.path === 'convert.py').map((e) => e.seq)));
    expect(v.notes.map((n) => n.kind)).toEqual(['verify', 'autopsy', 'verify']);
    expect(v.finished?.verdict).toBe('done');
    expect(v.needsYou).toEqual([]);
    expect(v.lastSeq).toBe(events.at(-1)!.seq);
  });

  test('order-free, duplicate-free and a bad line is counted, not thrown', async () => {
    const events = await runGoal(SIM_GOALS[0]!, {});
    const shuffled = [...events].reverse();
    const v = copilotView([...shuffled, events[3], { v: 1, seq: 99, type: 'plan' }, 'garbage', { v: 2, seq: 1, at: new Date().toISOString(), run: 'x', type: 'goal' }]);
    const clean = copilotView(events);
    expect(v.plan).toEqual(clean.plan);
    expect(v.finished).toEqual(clean.finished);
    expect(v.counts).toEqual({ folded: events.length, invalid: 3 });
  });

  test('mixed bodies show as members with their way in', async () => {
    const events = await runGoal(SIM_GOALS[0]!, { supply: { codex: 80, claude: 80, agy: 80 } }, 'mixed');
    const v = copilotView(events);
    expect(v.members.length).toBeGreaterThan(0);
    for (const m of v.members) expect(memberLabel(m)).toMatch(/^(Codex|Claude Code|Antigravity) · (structured|screen)$/);
  });

  test('an asking run shows ONE open ask until it is answered', async () => {
    const asking: SimGoal = {
      ...SIM_GOALS[1]!, id: 'G4', goal: 'Make the landing page for the launch.', files: { 'notes.txt': 'launch soon\n' },
      clarify: { ...(SIM_GOALS[1]!.clarify as Record<string, unknown>), questions: ['Which product is launching?', 'Which date goes on the page?'] },
    };
    const silent = copilotView(await runGoal(asking, {}));
    expect(silent.needsYou.map((a) => a.questions)).toEqual([['Which product is launching?', 'Which date goes on the page?']]);
    expect(silent.finished?.verdict).toBe('needs-you');
    const answered = copilotView(await runGoal(asking, { answer: (c) => Object.fromEntries(c.questions.map((q) => [q, 'Solar 1.0'])) }));
    expect(answered.needsYou).toEqual([]);
    expect(answered.finished?.verdict).toBe('done');
  });

  test('choice rows remain aligned and invalid options fall back to text', () => {
    const goal = parseClarified(JSON.stringify({ questions: ['Color?', 'Size?'], choices: [['Red', 'Blue'], ['one\nline', 'two']] }), loadCopilotPolicy());
    expect('questions' in goal && goal.questions).toEqual(['Color?', 'Size?']);
    expect('choices' in goal && goal.choices).toEqual([['Red', 'Blue'], []]);
    const legacy = parseClarified(JSON.stringify({ questions: ['Name?'] }), loadCopilotPolicy());
    expect('choices' in legacy).toBe(false);
  });

  test('the answer note is one numbered line per question (what the live port reads)', () => {
    expect(answerNote(['Solar 1.0', 'Jan\n4'])).toBe('1) Solar 1.0\n2) Jan 4');
  });
});

test('CHAT-PAGE-DESIGN-GUIDE: a homepage goal hands the page guide to the body and its page is finished; another goal gets neither', async () => {
  for (const [goal, page] of [['동네 카페 홈페이지', true], ['Convert the file.', false]] as const) {
    const root = mkdtempSync(join(tmpdir(), 'copilot-page-'));
    const world = createSimWorld(root, { ...SIM_GOALS[0]!, goal }, loadCopilotPolicy(), {});
    const briefs: string[] = [];
    let finished = 0;
    await runCopilotGoal({ goal, workdir: world.dir, mode: 'elanous' }, {
      ...world.ports,
      runPart: (request, onEvent) => { briefs.push(request.brief); return world.ports.runPart(request, onEvent); },
      finishPages: () => { finished += 1; return false; },
    }, { stateRoot: join(root, 'state'), runId: 'copilot-page' });
    expect(briefs.length).toBeGreaterThan(0);
    expect(briefs.every((brief) => brief.includes('data-kit="') === page)).toBe(true);
    expect(finished).toBe(briefs.length);
  }
});
