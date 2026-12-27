// Partial evidence only: independent component journeys do not establish the whole launch story.
import { simWorldScenarios as booking } from './launch-story-page-booking-part.js';
import { simWorldScenarios as firstScreen } from './desktop-first-screen.js';
import { simWorldScenarios as approvals } from './office-relay-browser-approval.js';
import { simWorldScenarios as publishing } from './publish-ends-with-link-and-qr.js';
import { simWorldScenarios as drafts } from './page-drafts-appear-one-by-one.js';
import { join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { handleCopilot } from '../../../nexus/api/copilot-route.js';
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAUNCH-STORY-THREE-MINUTES',
  title: 'A new member completes the launch story with safe handoffs and retry',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    let brainCalls = 0;
    const response = await handleCopilot(new Request('http://desktop/v1/copilot/draft', {
      method: 'POST', body: JSON.stringify({ goal: 'Make a booking page for my booth' }),
    }), {
      authorize: () => true, stateRoot: ctx.universeRoot, modes: () => [], start: async () => undefined,
      draft: (goal) => draftDoneWhen(goal, {
        policy: loadCopilotPolicy(), world: noFolderWorld(),
        llm: async () => { brainCalls++; return '{}'; },
      }),
    });
    const answer = await response.json() as { kind?: string };
    ctx.recorder.event('launch-story.first-line', { status: response.status, kind: answer.kind, brainCalls });
    if (response.status !== 200 || answer.kind !== 'chat' || brainCalls !== 0) {
      return simWorldFailure('First booking line did not enter chat without a folder or model');
    }
    // Session paths are captured on import, so run the real chat door in a fresh process.
    const root = join(ctx.universeRoot, 'chat-handoff');
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const output = join(root, 'result.json');
    const moduleUrl = new URL('./launch-story-chat-handoff.ts', import.meta.url).href;
    const script = `import { writeFileSync } from 'node:fs';
      const { launchStoryChatHandoff } = await import(${JSON.stringify(moduleUrl)});
      const result = await launchStoryChatHandoff(process.env.ELANOUS_STATE_DIR, 'Make a booking page for my booth');
      writeFileSync(process.env.LAUNCH_STORY_RESULT, JSON.stringify(result));`;
    const child = Bun.spawn({ cmd: [process.execPath, '-e', script], env: {
      ...process.env, HOME: home, USERPROFILE: home, CONATUS_DATA_DIR: join(root, 'conatus'),
      ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root,
      ELANOUS_SESSION_ROOT: join(root, 'sessions'), LAUNCH_STORY_RESULT: output,
    }, stdout: 'ignore', stderr: 'pipe' });
    const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (exitCode !== 0) return simWorldFailure(`Chat handoff failed (${exitCode}): ${stderr.slice(-2000)}`);
    const handoff = JSON.parse(readFileSync(output, 'utf8')) as {
      parts: Array<{ kind: string; title: string }>; page: string; visible: string; workId: string;
      repeatedWorkId?: string; workCount: number;
    };
    if (JSON.stringify(handoff.parts) !== JSON.stringify([{ kind: 'booking', title: 'Book a visit' }]) ||
        !handoff.page.includes('<h1>Oak Salon</h1>') || !handoff.visible.includes(handoff.workId)) {
      return simWorldFailure('Chat did not hand its booking page and work to the next screen');
    }
    if (handoff.repeatedWorkId !== handoff.workId || handoff.workCount !== 1) {
      return simWorldFailure('Repeating the booking request did not retain one work');
    }
    ctx.recorder.event('launch-story.chat-repeat', { sameWork: true, workCount: handoff.workCount });
    if (/[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f]/u.test(handoff.page + handoff.visible)) {
      return simWorldFailure('The booking page or chat output contains Korean');
    }
    ctx.recorder.event('launch-story.chat-handoff', { bookingParts: handoff.parts.length, shownInChat: true, english: true });
    // The remaining independent journeys are partial evidence only.

    const checks = [
      ['first-screen', firstScreen[0]!],
      ['drafts', drafts[0]!],
      ['booking-handoff', booking[0]!],
      ['approval', approvals[0]!],
      ['publish', publishing[0]!],
    ] as const;
    for (const [name, scenario] of checks) {
      const result = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, name) });
      ctx.recorder.event('launch-story.partial-step', { name, ok: result.ok });
      if (!result.ok) return result;
    }
    ctx.recorder.event('launch-story.partial', { componentJourneys: 5, completeStoryMeasured: false });
    return simWorldFailure('Full launch story is not measured: clean setup, all handoffs, approvals, retry and English screens', 'Full launch story is not measured');
  },
}];
