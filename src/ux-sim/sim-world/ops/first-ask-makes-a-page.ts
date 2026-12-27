// FIRST-ASK-MAKES-A-PAGE — partial evidence: the actual chat notice over file results.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withMadeNotice } from '../../../acp/made-notice.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCheck, runCopilotGoal, type CopilotPorts } from '../../../copilot/graph.js';
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { readMadePage } from '../../../kit/made-check/index.js';
import { handleCopilot, type CopilotStartInput } from '../../../nexus/api/copilot-route.js';
import { createSimWorld, type SimGoal } from '../copilot/copilot-world.js';
import { folderReadText, folderSnapshot } from '../../../copilot/folder.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-ASK-MAKES-A-PAGE',
  title: 'Homepage results are checked before they are accepted',
  async run(ctx) {
    const base = join(ctx.universeRoot, 'homepage-notice');
    const cases = [
      { name: 'frame', html: '<h1>Site</h1><textarea></textarea>', expected: 'only a frame' },
      { name: 'empty', html: '', expected: 'only a frame' },
      { name: 'missing', html: null, expected: 'I could not verify the page' },
      { name: 'full', html: '<h1>Our bakery</h1><p>Fresh bread is baked every morning with locally grown ingredients for our neighborhood.</p><p>Visit us Monday through Saturday for bread, pastries, and coffee.</p>', expected: 'I made it.' },
    ];
    for (const item of cases) {
      const workspace = join(base, item.name);
      if (item.html !== null) {
        mkdirSync(join(workspace, 'frontend'), { recursive: true });
        writeFileSync(join(workspace, 'frontend', 'index.html'), item.html);
      }
      let said = '';
      const turn = { sessionId: item.name, cwd: base, userText: 'Make me a homepage', isAborted: () => false,
        push: async (chunk: string) => { said += chunk; },
        pushToolCall: async (_call: { id: string; name: string; args: Record<string, unknown> }) => {},
        pushToolResult: async (_call: { id: string; name: string; result: unknown }) => {} };
      await withMadeNotice<typeof turn>(async (chat) => {
        await chat.pushToolCall({ id: 'build', name: 'app_build', args: {} });
        await chat.pushToolResult({ id: 'build', name: 'app_build', result: { local: { workspace } } });
        await chat.push('I made it.');
      }, { machineLocale: () => 'en-US' })(turn);
      ctx.recorder.event('homepage.notice', { name: item.name, said });
      if (!said.includes(item.expected) || (item.name === 'full' && said !== 'I made it.') ||
          (item.name === 'missing' && !said.includes('try again')))
        return { ok: false, diff: `${item.name}: unexpected chat: ${said}` };
    }
    const policy = loadCopilotPolicy();
    const ports = { policy, snapshot: (dir: string) => folderSnapshot(dir, policy), readText: folderReadText } as CopilotPorts;
    const check = { id: 'homepage', kind: 'file', path: 'frontend/index.html' } as const;
    const frame = await runCheck(check, join(base, 'frame'), ports, 'Make me a homepage');
    const full = await runCheck(check, join(base, 'full'), ports, 'Make me a homepage');
    ctx.recorder.event('homepage.verify', { frame: frame.ok, full: full.ok });
    if (frame.ok !== false || full.ok !== true) return { ok: false, diff: `homepage file check: frame=${frame.ok}, full=${full.ok}` };
    // The real draft and run doors over an empty folder; only brain and worker are simulated.
    const goal: SimGoal = {
      id: 'FIRST-PAGE', goal: 'Make me a homepage and publish it', files: {},
      clarify: { deliverable: 'index.html', constraints: [], questions: [], doneWhen: [{ id: 'c1', kind: 'file', path: 'index.html' }] },
      plan: { parts: [{ id: 'p1', title: 'Homepage', kind: 'design', brief: 'Create a useful static homepage.', dependsOn: [], checks: ['c1'] }] },
      judge: {},
      correct: { p1: { 'index.html': '<h1>Our bakery</h1><p>Fresh bread is baked every morning with locally grown ingredients for our neighborhood.</p><p>Visit us Monday through Saturday for bread, pastries, and coffee.</p>' } },
      flawed: { p1: { 'index.html': '<h1>Site</h1><textarea></textarea>' } },
    };
    const world = createSimWorld(join(base, 'first-run'), goal, policy, { flaws: { 'FIRST-PAGE:p1:elanous': [1] } });
    const stateRoot = join(base, 'state');
    let run: Promise<unknown> | undefined;
    const deps = {
      authorize: () => true, stateRoot, modes: () => ['elanous'], newRunId: () => 'copilot-first-page',
      projectFolder: (id: string) => id === 'first-project' ? world.dir : null,
      draft: (line: string) => draftDoneWhen(line, { policy, world: noFolderWorld(), llm: world.ports.llm }),
      start: (input: CopilotStartInput, signal: AbortSignal) => {
        run = runCopilotGoal({ goal: input.goal, workdir: input.workdir, mode: input.mode, preset: input.preset }, world.ports, { stateRoot, runId: input.runId, signal });
        return run;
      },
    };
    const post = async (path: string, body: unknown) => {
      const res = await handleCopilot(new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) }), deps);
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };
    const draft = await post('/v1/copilot/draft', { goal: goal.goal });
    if (draft.status !== 200 || draft.body.kind !== 'goal' || !Array.isArray(draft.body.doneWhen)) return { ok: false, diff: `first draft: ${JSON.stringify(draft)}` };
    const started = await post('/v1/copilot/runs', { goal: goal.goal, projectId: 'first-project', mode: 'elanous', doneWhen: draft.body.doneWhen, deliverable: draft.body.deliverable });
    if (started.status !== 202 || started.body.run !== 'copilot-first-page' || !run) return { ok: false, diff: `first start: ${JSON.stringify(started)}` };
    const result = await run as { terminal?: string };
    if (result.terminal !== 'done') return { ok: false, diff: `first run: ${result.terminal}` };
    if (world.runParts.length !== 2 || world.runParts[0]?.attempt !== 1 || world.runParts[1]?.attempt !== 2) return { ok: false, diff: `frame was not retried: ${JSON.stringify(world.runParts)}` };
    const page = readMadePage(readFileSync(join(world.dir, 'index.html'), 'utf8'));
    if (page.state !== 'filled') return { ok: false, diff: `first page: ${page.state}` };
    ctx.recorder.event('homepage.first-run', { draft: draft.body.kind, start: started.status, terminal: result.terminal, page: page.state });
    return { ok: true };
  },
}];
