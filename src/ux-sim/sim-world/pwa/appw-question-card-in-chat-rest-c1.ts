// The chat card and conductor run with a scripted brain and an in-process network boundary.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { createSimWorld, SIM_GOALS } from '../copilot/copilot-world.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import { copilotView } from '../../../copilot/copilot-view.js';
import { askHere, answerHere } from '../../../copilot/ask-here.js';
import { answersOf } from '../../../copilot/live.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-QUESTION-CARD-IN-CHAT-REST-C1',
  title: 'Answer planning questions in chat on computer and phone',
  async run(ctx) {
    const React = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const stage = '../../../../apps/pwa/src/components/stage/StageShared.tsx';
    const chat = '../../../../apps/pwa/src/components/goal/GoalRunCard.tsx';
    const { StageNeedsYouCard } = await import(stage);
    const { GoalRunCard } = await import(chat);
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const failures: string[] = [];
    try {
      for (const width of [1200, 390]) for (const open of [false, true, 'unresolved'] as const) {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerWidth: width } });
        const root = join(ctx.universeRoot, `question-${ctx.seed}-${width}-${open}`);
        const base = SIM_GOALS[0]!;
        const goal = { ...base, id: `Q${width}-${open}`, clarify: { ...(base.clarify as object), questions: ['Which color?', 'Which size?'], choices: [['Red', 'Blue'], open ? [] : ['Small', 'Large']] } };
        const world = createSimWorld(root, goal, loadCopilotPolicy());
        const runId = `copilot-question-${ctx.seed}-${width}-${open}`;
        const ask = askHere(runId);
        const events: any[] = [];
        let raised!: () => void;
        const waiting = new Promise<void>((resolve) => { raised = resolve; });
        let secondPrompt = '';
        let planned = '';
        const run = runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode: 'elanous' }, {
          ...world.ports,
          llm: async (system, user) => {
            if (system.startsWith('You turn a goal') && user.includes('The person answered:')) {
              secondPrompt = user;
              // The brain may omit answers from its summary; planning must still see the original selections.
              return JSON.stringify({ ...(base.clarify as object), constraints: [], questions: open === 'unresolved' ? ['Which size?'] : [] });
            }
            if (system.startsWith('Split the goal')) planned = user;
            return world.ports.llm(system, user);
          },
          askHuman: async (card, onRaised) => {
            const result = await ask(onRaised, undefined, 5000);
            return result.note === null ? { answered: false, card: result.card, answers: {} } : { answered: true, card: result.card, answers: answersOf(card.questions, result.note) };
          },
        }, { stateRoot: join(root, 'state'), runId, onEvent: (event) => { events.push(event); if (event.type === 'needs-you' && event.card) raised(); } });
        await waiting;
        const shown = copilotView(events).needsYou[0];
        if (!shown) { failures.push(`${width}: question did not reach the chat`); await run; continue; }
        const sent: Array<{ path: string; body: unknown }> = [];
        const client = { fetchJson: async (path: string, init?: RequestInit) => {
          if (!init) {
            if (path !== `/v1/copilot/runs/${runId}/events?after=0`) throw new Error(`unexpected event request: ${path}`);
            return { events, active: true, error: null };
          }
          const body = JSON.parse(String(init.body));
          sent.push({ path, body });
          if (!answerHere(body.card, body.note)) throw new Error('question not open');
          return {};
        }, fetchResponse: async () => new Response(null, { status: 404 }) };
        let tree: any;
        await act(async () => { tree = create(React.createElement(GoalRunCard, { client, started: { run: runId, goal: goal.goal, projectId: null }, onAgain() {}, onClose() {} })); });
        const button = (label: string) => tree.root.findAllByType('button').find((b: any) => b.children.join('').trim() === label);
        const send = () => tree.root.findAllByType('button').find((b: any) => b.props['data-stage-needs-send'] !== undefined);
        for (const label of open ? ['Red', 'Blue', 'Use your best judgment'] : ['Red', 'Blue', 'Small', 'Large']) if (!button(label)) failures.push(`${width}: missing choice ${label}`);
        if (!send()?.props.disabled || sent.length !== 0) failures.push(`${width}: send enabled before answering`);
        const selected = open ? ['Red', 'Use your best judgment'] : ['Red', 'Small'];
        for (let i = 0; i < selected.length; i++) {
          const b = button(selected[i]!);
          if (b) await act(async () => b.props.onClick());
          if (button(selected[i]!)?.props['aria-pressed'] !== true) failures.push(`${width}: one press did not select ${selected[i]}`);
          if (i === 0 && (!send()?.props.disabled || sent.length !== 0)) failures.push(`${width}: send enabled with an unanswered question`);
        }
        if (!send() || send().props.disabled) failures.push(`${width}: cannot send after choices`);
        else await act(async () => send().props.onClick());
        const expectedNote = open ? '1) Red\n2) Use your best judgment' : '1) Red\n2) Small';
        if (JSON.stringify(sent) !== JSON.stringify([{ path: `/v1/copilot/runs/${runId}/answer`, body: { card: shown.card, note: expectedNote } }])) failures.push(`${width}: one send did not post exactly the selected answers`);
        await act(async () => tree.unmount());
        await run;
        const answered = events.find((e) => e.type === 'answered');
        if (JSON.stringify(answered?.answers) !== (open ? '{"Which color?":"Red","Which size?":"Use your best judgment"}' : '{"Which color?":"Red","Which size?":"Small"}')) failures.push(`${width}: conductor did not receive exact answers`);
        if (!secondPrompt.includes(open ? 'Q: Which color?\nA: Red\nQ: Which size?\nA: Use your best judgment' : 'Q: Which color?\nA: Red\nQ: Which size?\nA: Small')) failures.push(`${width}: clarification did not receive answers`);
        if (open === 'unresolved') {
          if (planned || !events.some((e) => e.type === 'needs-you' && e.why === 'A required fact could not be decided from the folder.' && JSON.stringify(e.questions) === '["Which size?"]')) failures.push(`${width}: unresolved fact did not stop planning`);
        } else {
          const answerLines = planned.split('\n').filter((line) => line.startsWith("Person's exact answers (JSON): "));
          const expectedLine = open ? `Person's exact answers (JSON): {"Which color?":"Red","Which size?":"Use your best judgment"}` : `Person's exact answers (JSON): {"Which color?":"Red","Which size?":"Small"}`;
          if (JSON.stringify(answerLines) !== JSON.stringify([expectedLine])) failures.push(`${width}: planning did not receive only the exact choices`);
        }
        const legacy: string[] = [];
        await act(async () => { tree = create(React.createElement(StageNeedsYouCard, { ask: { card: 'legacy', seq: 1, why: '', questions: ['What name?'] }, source: { answer: async (_card: string, note: string) => { legacy.push(note); return { kind: 'ok', value: null }; } }, onSent() {}, onError() {} })); });
        const input = tree.root.findByType('input');
        await act(async () => input.props.onChange({ target: { value: 'Ada' } }));
        const legacySend = tree.root.findAllByType('button').find((b: any) => b.props['data-stage-needs-send'] !== undefined);
        if (!legacySend || legacySend.props.disabled) failures.push(`${width}: legacy text answer unavailable`);
        else await act(async () => legacySend.props.onClick());
        if (JSON.stringify(legacy) !== JSON.stringify(['1) Ada'])) failures.push(`${width}: legacy text answer changed`);
        if (tree.root.findByType('input').props.disabled !== true || tree.root.findAllByType('button').some((b: any) => b.props['data-stage-needs-send'] !== undefined)) failures.push(`${width}: legacy sent state changed`);
        await act(async () => tree.unmount());
        const later: string[] = [];
        await act(async () => { tree = create(React.createElement(StageNeedsYouCard, { ask: { card: 'legacy', seq: 1, why: 'A reason', questions: ['What name?'] }, source: { notNow: async (card: string) => { later.push(card); return { kind: 'ok', value: null }; } }, onSent() {}, onError() {} })); });
        if (!JSON.stringify(tree.toJSON()).includes('A reason')) failures.push(`${width}: legacy reason was hidden`);
        const defer = tree.root.findAllByType('button').find((b: any) => b.props['data-stage-needs-not-now'] !== undefined);
        if (!defer) failures.push(`${width}: legacy not-now unavailable`);
        else await act(async () => defer.props.onClick());
        if (JSON.stringify(later) !== '["legacy"]' || tree.root.findAllByType('button').some((b: any) => b.props['data-stage-needs-not-now'] !== undefined)) failures.push(`${width}: legacy not-now changed`);
        await act(async () => tree.unmount());
        const errors: string[] = [];
        await act(async () => { tree = create(React.createElement(StageNeedsYouCard, { ask: { card: 'legacy', seq: 1, why: '', questions: ['What name?'] }, source: { answer: async () => ({ kind: 'error', message: 'offline' }) }, onSent() {}, onError: (error: string) => errors.push(error) })); });
        await act(async () => tree.root.findByType('input').props.onChange({ target: { value: 'Ada' } }));
        await act(async () => tree.root.findAllByType('button').find((b: any) => b.props['data-stage-needs-send'] !== undefined).props.onClick());
        if (JSON.stringify(errors) !== '["Your answer was not sent (offline)."]' || tree.root.findByType('input').props.disabled) failures.push(`${width}: legacy retry after failure changed`);
        await act(async () => tree.unmount());
      }
    } finally {
      if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window');
    }
    ctx.recorder.event('pwa.question-card-planning', { failures });
    return failures.length ? { ok: false, diff: failures.join('; ') } : { ok: true };
  },
}];
