// COPILOT-ABSORB ① (대표 12-06 18:1x «코파일럿을 흡수하는 형태로» · 18:2x «채팅에서 이미 프로젝트를 만들었을 것 — 그러면 지나가고,
// 아니면 지정하는 형태») — sim scene over the REAL copilot door (src/nexus/api/copilot-route.ts: POST /v1/copilot/draft ·
// POST /v1/copilot/runs with accepted checks), the REAL clarify prompt and parser (src/copilot/entry-draft.ts → goal.ts) under the
// REAL policy, the REAL entry rules (src/copilot/entry.ts) and the REAL conductor graph (runCopilotGoal) on the scripted bodies of
// copilot-world.ts (goal G1). Only the brain and the bodies are scripted (the sim world's ports).
// Done-when: a conversation with a project → 0 questions; the draft reads THAT project's folder (no folder field).
// Done-when: a conversation without a project → exactly one question (the project pick), default = the most recent project.
// Done-when: the draft checks accepted with ⏎ run through the conductor as a preset: its `clarified` = exactly those checks, it
//            raises no card (asked once), and the run ends done on the files.
// Done-when: an edited draft (one removed · one line added) is what the conductor runs; a chat line («thanks!») or a brain error
//            is a chat line (kind chat), never a card. The ⏎ press itself is the card's own test (GoalDraftCard.test.tsx).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { handleCopilot, type CopilotStartInput } from '../../../nexus/api/copilot-route.js';
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { acceptedChecks, defaultEntryProject, entryAsks, type DraftAnswer } from '../../../copilot/entry.js';
import { readCopilotEvents, copilotEventsPath, type CopilotEvent } from '../../../copilot/events.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import { SIM_GOALS, createSimWorld } from '../copilot/copilot-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-GOAL-ENTRY',
  title: 'Goal entry: a project chat asks nothing · no project = one pick · the draft checks run with ⏎ through the conductor · a chat line stays a chat line',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = loadCopilotPolicy();
    const goalDef = SIM_GOALS[0]!;
    const world = createSimWorld(join(ctx.universeRoot, 'worlds'), goalDef, policy);
    const blog = join(ctx.universeRoot, 'projects', 'blog');
    mkdirSync(blog, { recursive: true });
    const projects = [
      { id: 'p-blog', name: 'blog', primaryFolder: blog, createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'p-sales', name: 'sales', primaryFolder: world.dir, createdAt: '2026-12-05T00:00:00.000Z' },
      { id: 'p-nofolder', name: 'idea', createdAt: '2026-12-06T00:00:00.000Z' },
    ];
    const stateRoot = join(ctx.universeRoot, 'state');
    const seen: { workdir: string | null; user: string }[] = [];
    const runs: Promise<unknown>[] = [];
    const started: CopilotStartInput[] = [];
    const deps = {
      authorize: () => true, stateRoot, modes: () => Object.keys(policy.modes),
      // the REAL conductor graph, as the live door runs it (liveCopilotStart), on the sim world's ports
      start: (input: CopilotStartInput, signal: AbortSignal) => {
        started.push(input);
        const p = runCopilotGoal({ goal: input.goal, workdir: input.workdir, mode: input.mode, ...(input.preset ? { preset: input.preset } : {}) }, world.ports,
          { stateRoot, runId: input.runId, signal });
        runs.push(p.catch(() => null));
        return p;
      },
      newRunId: () => `copilot-sim-${started.length + 1}`,
      projectFolder: (id: string) => projects.find((p) => p.id === id)?.primaryFolder ?? null,
      draft: (goal: string, workdir: string | null) => draftDoneWhen(goal, {
        policy, world: workdir ? world.ports.world(workdir) : noFolderWorld(),
        llm: async (system: string, user: string) => {
          seen.push({ workdir, user });
          const goalLine = /^Goal: (.*)$/m.exec(user)?.[1] ?? '';
          if (goalLine === 'thanks!') return JSON.stringify({ deliverable: '', constraints: [], questions: [], doneWhen: [] });
          if (goalLine !== goalDef.goal) throw new Error('brain down');
          return world.ports.llm(system, user);
        },
      }),
    };
    const post = async (path: string, body: unknown) => {
      const res = await handleCopilot(new Request(`http://x${path}`, { method: 'POST', body: JSON.stringify(body) }), deps);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const eventsOf = (run: string): CopilotEvent[] => readCopilotEvents(copilotEventsPath(stateRoot, run));

    // 1 · a conversation that already belongs to a project: no folder question, the draft reads that folder.
    check('project chat: 0 questions', entryAsks('p-sales'), { project: false, questions: 0 });
    const d1 = await post('/v1/copilot/draft', { goal: goalDef.goal, projectId: 'p-sales' });
    check('the draft reads the project\'s folder (its files are in the brain\'s world)', { folder: seen.at(-1)?.workdir === world.dir, files: /sales\.csv/.test(seen.at(-1)?.user ?? '') }, { folder: true, files: true });
    const draft = d1.body as DraftAnswer;
    const doneWhen = draft.kind === 'goal' ? draft.doneWhen : [];
    check('the draft is a goal with the brain\'s checks', doneWhen.map((c) => c.id), ['c1', 'c2']);

    // 2 · ⏎ accepts the draft as is → the conductor runs exactly those checks (a preset · no card) and ends done on the files.
    const r1 = await post('/v1/copilot/runs', { goal: goalDef.goal, projectId: 'p-sales', mode: 'elanous', doneWhen: acceptedChecks(doneWhen, [], []), deliverable: draft.kind === 'goal' ? draft.deliverable : '' });
    check('⏎ starts the run (202) tagged with the project', [r1.status, r1.body.run, started[0]?.project], [202, 'copilot-sim-1', 'p-sales']);
    await Promise.all(runs);
    const e1 = eventsOf('copilot-sim-1');
    const clarified = e1.find((e) => e.type === 'clarified');
    const done = e1.find((e) => e.type === 'done');
    check('the conductor\'s done-when = the accepted checks · no card · done on the files', {
      checks: clarified?.type === 'clarified' ? clarified.doneWhen : null, cards: e1.filter((e) => e.type === 'needs-you').length + world.cards.length,
      verdict: done?.type === 'done' ? done.verdict : null,
    }, { checks: doneWhen, cards: 0, verdict: 'done' });

    // 3 · a conversation without a project: one question, the project pick, default = the most recent project with a folder.
    check('no project: exactly one question', entryAsks(null), { project: true, questions: 1 });
    check('the pick defaults to the most recent project that has a folder', defaultEntryProject(projects)?.id, 'p-sales');
    const before = seen.length;
    const d2 = await post('/v1/copilot/draft', { goal: goalDef.goal });
    check('without a project the draft reads «no folder yet» (it still drafts the checks)', { kind: (d2.body as DraftAnswer).kind, folder: seen[before] ? seen[before]!.workdir : 'not asked' }, { kind: 'goal', folder: null });

    // 4 · an edited draft: one check removed, one line added (a judge over the files the draft names) — the conductor runs the edit.
    const edited = acceptedChecks(doneWhen, ['c2'], ['The report has a title line']);
    check('the edit = c1 ⊕ one judge check over the draft\'s files', edited?.map((c) => `${c.id}:${c.kind}:${c.kind === 'judge' ? c.paths.join(',') : c.kind === 'file' ? c.path : ''}`), ['c1:file:report.md', 'added-1:judge:report.md,sales.csv']);
    await post('/v1/copilot/runs', { goal: goalDef.goal, projectId: 'p-sales', mode: 'elanous', doneWhen: edited });
    await Promise.all(runs);
    const c2 = eventsOf('copilot-sim-2').find((e) => e.type === 'clarified');
    check('the conductor runs the edited checks', c2?.type === 'clarified' ? c2.doneWhen.map((c) => c.id) : null, ['c1', 'added-1']);
    check('removing every check leaves nothing to start with', acceptedChecks(doneWhen, ['c1', 'c2'], []), null);

    // 5 · a chat line and a brain error stay chat lines — never a card; a project with no folder is refused with its reason.
    const chat = await post('/v1/copilot/draft', { goal: 'thanks!', projectId: 'p-sales' });
    const down = await post('/v1/copilot/draft', { goal: 'Plan my week', projectId: 'p-sales' });
    check('«thanks!» is a chat line · a brain error is a chat line', [(chat.body as DraftAnswer).kind, (down.body as DraftAnswer).kind], ['chat', 'chat']);
    const noFolder = await post('/v1/copilot/runs', { goal: goalDef.goal, projectId: 'p-nofolder', doneWhen });
    check('a project with no folder on this computer is refused with its own reason', [noFolder.status, noFolder.body.error], [404, 'project-folder-unknown']);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
