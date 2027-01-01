import { strictEqual } from 'node:assert';
function deepStrictEqual(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`);
}
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createChildPluginRoutes } from '../../../cli/child-plugin-routes.js';
import { getAskUserQuestionResolver, setAskUserQuestionResolver } from '../../../ask-user-question/tool.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import type { BoundedInterviewCard } from '../../../graph-runner/app-build/bounded-interview.js';
import { currentInterviewSurface, withInterviewSession } from '../../../graph-runner/app-build/interview-surface.js';
import type { SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-RULES-REASON-SHOWN', title: 'Rule reasons on assumed lines',
  async run(ctx) {
    try {
      async function trial(edit: boolean) {
        let seen: BoundedInterviewCard | undefined;
        const registry = createSourcePlanningRegistry({
          callLLM: async () => ({ text: JSON.stringify({ assumptions: [{ statement: 'assumed: Offer reminders', source: 'assumed' }] }), provider: 'fake', model: 'fake' }),
          interview: { askUser: async card => { seen = card; return edit ? { kind: 'answered', editedAssumptions: { a1: 'Use a different form' } } : { kind: 'accept-recommended' }; } },
        });
        const state = await runGraph(graph, { input: { ask: 'Build a booking app' }, verifiedOwnerId: 'synthetic-owner', quiet: true,
          deps: { root: join(ctx.universeRoot, edit ? 'edited' : 'accepted'), capabilityProviders: registry } });
        const node = state.nodes[0];
        const output = typeof node?.output === 'string' ? JSON.parse(node.output) : node?.output as any;
        return { seen, result: output?.result };
      }
      const accepted = await trial(false);
      strictEqual(accepted.result?.interviewOutcome, 'accept-recommended');
      deepStrictEqual(accepted.seen?.assumptions.map(({ statement, why, leaveWhen }) => [statement, why, leaveWhen]), [
        ['assumed: Form: service-file', 'A native service with one file stores the records.', 'More than one computer must write, or the app must be open while the computer is off.'],
        ['assumed: Sign-in: link', 'A link controls access for invited people.', 'Measure whether the current form still meets the requirements.'],
        ['assumed: Database: file', 'A file keeps records on the local computer.', 'Measure whether the current form still meets the requirements.'],
        ['assumed: Deployment location: a', 'The app runs natively on this computer while it is on.', 'The app must be open while the computer is off.'],
        ['assumed: Guess: Offer reminders', undefined, undefined],
      ]);
      deepStrictEqual(accepted.seen?.assumptions[4], { id: 'a5', statement: 'assumed: Guess: Offer reminders', source: 'assumed' });
      const edited = await trial(true);
      deepStrictEqual(edited.result?.interviewCard?.assumptions[0], { id: 'a1', statement: 'user: Use a different form', source: 'user' });

      // Enter through the shipped plugin route. Only the outside model and the
      // human question channel are fake; the production planner builds the card.
      const previous = getAskUserQuestionResolver();
      try {
        const diagrams: Record<string, string> = {
          context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
          dataModel: '```mermaid\nerDiagram\n TICKET {\n string id PK\n }\n```',
          sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST reserve\n API-->>Browser: Reserved\n```',
        };
        const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate reserve round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
          markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? `\n${diagrams[key]}` : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
          sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])) };
        const roles = ['architecture', 'database', 'backend', 'frontend', 'test'];
        const plan = { plan: roles.map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
        for (const edit of [false, true]) {
          let shown = '';
          setAskUserQuestionResolver(async (request, session) => {
            strictEqual(session?.sessionId, 'synthetic-session');
            shown = request.questions[0]!.question;
            return edit ? { answers: { assumptions: 'Other' }, otherText: { assumptions: 'a1=Use a different form' } }
              : { answers: { assumptions: 'Accept assumptions' } };
          });
          let architecturePrompt = '';
          const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
            if (prompt.includes('Stage: architecture.')) architecturePrompt = prompt;
            return { text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Offer reminders', source: 'assumed' }] }
              : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fake', model: 'fake' };
          } });
          const routes = createChildPluginRoutes({ verifiedOwner: { id: 'synthetic-owner' }, resolveSessionId: () => 'synthetic-session',
            graphDeps: { root: join(ctx.universeRoot, edit ? 'door-edit' : 'door-accept'), capabilityProviders: registry } });
          const response = await routes.dispatchPluginTool('app_build_plan', { ask: 'Build a booking app', seedRequested: false });
          strictEqual(response.ok, true, `expected successful route; observed ${JSON.stringify(response)}`);
          const state = (response as any).result;
          strictEqual(state.status, 'done', `expected completed planning; observed ${JSON.stringify(state)}`);
          const output = state.nodes[0]?.output;
          const built = (typeof output === 'string' ? JSON.parse(output) : output).result;
          for (const text of ['Why: A native service with one file stores the records.', 'Change it when: More than one computer must write, or the app must be open while the computer is off.',
            'Why: A link controls access for invited people.', 'Why: A file keeps records on the local computer.',
            'Change it when: Measure whether the current form still meets the requirements.',
            'Why: The app runs natively on this computer while it is on.',
            'Change it when: The app must be open while the computer is off.', 'Guess: Offer reminders']) {
            if (!shown.includes(text)) throw new Error(`expected shown card to contain ${JSON.stringify(text)}; observed ${JSON.stringify(shown)}`);
          }
          strictEqual(built.interviewOutcome, edit ? 'answered' : 'accept-recommended', `expected accepted/edit outcome; observed ${built.interviewOutcome}`);
          if (edit) {
            deepStrictEqual(built.interviewCard.assumptions[0], { id: 'a1', statement: 'user: Use a different form', source: 'user' });
            if (!architecturePrompt.includes('user: Use a different form'))
              throw new Error(`expected architecture input to contain the human edit; observed ${JSON.stringify(architecturePrompt)}`);
            let afterEdit = '';
            setAskUserQuestionResolver(async request => {
              afterEdit = request.questions[0]!.question;
              return { answers: { assumptions: 'Accept assumptions' } };
            });
            await withInterviewSession('synthetic-session', () => currentInterviewSurface()!.askUser(built.interviewCard));
            const editedLine = afterEdit.split('\n\n')[0];
            strictEqual(editedLine, 'a1: user: Use a different form', `expected only the person-given line without the rule reason; observed ${JSON.stringify(editedLine)}`);
          } else {
            strictEqual(built.interviewCard.schemaVersion, 1, `expected a built version 1 card; observed ${JSON.stringify(built.interviewCard)}`);
            deepStrictEqual(built.interviewCard.assumptions, [
              { id: 'a1', statement: 'assumed: Form: service-file', source: 'assumed', why: 'A native service with one file stores the records.', leaveWhen: 'More than one computer must write, or the app must be open while the computer is off.' },
              { id: 'a2', statement: 'assumed: Sign-in: link', source: 'assumed', why: 'A link controls access for invited people.', leaveWhen: 'Measure whether the current form still meets the requirements.' },
              { id: 'a3', statement: 'assumed: Database: file', source: 'assumed', why: 'A file keeps records on the local computer.', leaveWhen: 'Measure whether the current form still meets the requirements.' },
              { id: 'a4', statement: 'assumed: Deployment location: a', source: 'assumed', why: 'The app runs natively on this computer while it is on.', leaveWhen: 'The app must be open while the computer is off.' },
              { id: 'a5', statement: 'assumed: Guess: Offer reminders', source: 'assumed' },
            ]);
          }
        }
      } finally { setAskUserQuestionResolver(previous); }
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
