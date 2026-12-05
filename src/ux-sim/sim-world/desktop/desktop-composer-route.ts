// Done when: at least 18 of 20 synthetic inputs route to their literal project, chat, browser, or terminal destination.
// Done when: the chosen destination is accompanied by its literal human-readable reason.
// Done when: one explicit project correction overrides the proposed destination and reports why.
// This exercises Home's actual routeHint boundary, not a substitute classifier or a rendered desktop.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { routeHint, type RouteHint, type RouteProject, type RouteSession } from '../../../../apps/pwa/src/lib/desktop-home.js';
import type { SimWorldScenario } from '../types.js';

// Home currently supplies no message to routeHint. The optional sixth argument exposes that missing input without
// fabricating a router: once the product accepts text at this boundary, the same literal cases can turn green.
type MessageRouter = (projects: RouteProject[], sessions: RouteSession[], picked: string | null | undefined,
  now: number, recentMs: number, message: string) => RouteHint;
// routeHint's sixth argument is now the open folder (DESKTOP-NOTICED-CROSS-PROJECT), not text: the message is still unread.
const routeMessage: MessageRouter = (projects, sessions, picked, now, recentMs) => routeHint(projects, sessions, picked, now, recentMs);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-COMPOSER-ROUTE',
  title: 'A single composer routes input to the right project or conversation with a visible reason',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'composer-device');
    mkdirSync(root, { recursive: true });
    const projects = [{ id: 'website', name: 'Website' }, { id: 'notes', name: 'Lecture notes' }];
    const sessions = [{ projectId: 'website', updatedAt: '2026-12-03T13:00:00Z' }];
    const cases = [
      ['Update the Website landing page', 'website'], ['Fix the Website header', 'website'],
      ['Improve the Website footer', 'website'], ['Change the Website homepage', 'website'],
      ['Review the Website navigation', 'website'], ['Summarize my Lecture notes', 'notes'],
      ['Edit my Lecture notes', 'notes'], ['Organize the Lecture notes', 'notes'],
      ['Review the Lecture notes', 'notes'], ['Add an outline to Lecture notes', 'notes'],
      ['Hello, how are you?', 'chat'], ['Explain a black hole', 'chat'], ['Tell me a joke', 'chat'],
      ['What is recursion?', 'chat'], ['Help me brainstorm a name', 'chat'],
      ['Open example.com in the browser', 'browser'], ['Browse to example.org', 'browser'],
      ['Run the tests in the terminal', 'terminal'], ['Open a terminal', 'terminal'],
      ['Show git status in the terminal', 'terminal'],
    ] as const;
    writeFileSync(join(root, 'requests.json'), JSON.stringify(cases));
    const requests = JSON.parse(readFileSync(join(root, 'requests.json'), 'utf8')) as [string, string][];
    const now = Date.parse('2026-12-03T14:00:00Z');
    const results = requests.map(([message, expected]) => {
      const hint = routeMessage(projects, sessions, undefined, now, 86_400_000, message);
      // Until Home exposes browser/terminal kinds, projectId is the only actual destination it reports.
      const actual = hint.projectId ?? (hint.label.toLowerCase() === 'chat' ? 'chat' : hint.label.toLowerCase());
      ctx.recorder.event('composer.route', { message, expected, actual, reason: hint.reason });
      return { expected, actual };
    });
    const correct = results.filter((r) => r.actual === r.expected).length;
    ctx.recorder.step('20 literal destinations');
    ctx.recorder.event('composer.accuracy', { correct, total: requests.length, required: 18 });
    const suggested = routeMessage(projects, sessions, undefined, now, 86_400_000, 'Update the Website landing page');
    const reasonOk = suggested.projectId === 'website' && suggested.label === 'Website' && suggested.reason === 'your latest conversation is there';
    ctx.recorder.step('destination and reason');
    ctx.recorder.event('composer.reason', { ...suggested, matches: reasonOk });
    const corrected = routeMessage(projects, sessions, 'notes', now, 86_400_000, 'Update the Website landing page');
    const correctionOk = corrected.projectId === 'notes' && corrected.label === 'Lecture notes' && corrected.reason === 'you picked this project';
    ctx.recorder.step('one correction');
    ctx.recorder.event('composer.correction', { ...corrected, matches: correctionOk });
    if (correct < 18) return { ok: false, diff: 'composer does not route at least 18 of 20 inputs to their intended destinations', reason: 'composer does not route at least 18 of 20 inputs to their intended destinations' };
    if (!reasonOk) return { ok: false, diff: 'composer does not report the expected destination and reason', reason: 'composer does not report the expected destination and reason' };
    if (!correctionOk) return { ok: false, diff: 'one project correction does not override the suggested destination', reason: 'one project correction does not override the suggested destination' };
    return { ok: true };
  },
}];
