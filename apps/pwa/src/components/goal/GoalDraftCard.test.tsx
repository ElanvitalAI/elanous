// COPILOT-ABSORB ① — the one ask before a goal runs: ⏎ accepts the conductor's draft as is · a project chat shows no project pick ·
// while the run is being started, «Just chat» and Esc do nothing (one action: never a run AND a chat).
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { GoalDraftCard, type GoalDraftAccept } from './GoalDraftCard';
import type { CopilotCheck } from '../../../../../src/copilot/events';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const draft: CopilotCheck[] = [
  { id: 'c1', kind: 'file', path: 'report.md', contains: 'Total' },
  { id: 'c2', kind: 'judge', question: 'Does report.md give a total per region?', paths: ['report.md'] },
];
const projects = [{ id: 'p-old', name: 'old', primaryFolder: '/w/old', createdAt: '2026-12-01T00:00:00.000Z' }, { id: 'p-new', name: 'new', primaryFolder: '/w/new', createdAt: '2026-12-05T00:00:00.000Z' }];

async function render(props: { projectId: string | null; busy?: boolean }) {
  const accepted: GoalDraftAccept[] = [];
  let chats = 0;
  const client = { fetchJson: async () => ({}), fetchResponse: async () => new Response('{}') };
  await act(async () => {
    tree = create(
      <DaemonContext.Provider value={{ client } as never}>
        <GoalDraftCard goal="Summarize the sales" draft={draft} deliverable="report.md" projectId={props.projectId} projects={projects}
          desktop busy={props.busy ?? false} error="" onAccept={(a) => accepted.push(a)} onChat={() => { chats += 1; }} />
      </DaemonContext.Provider>,
    );
  });
  const form = tree!.root.find((n) => n.type === 'form' && n.props['data-elanous-goal-draft'] !== undefined);
  return { accepted, chats: () => chats, form };
}
const key = (key: string) => ({ key, preventDefault() {}, nativeEvent: { isComposing: false } });

test('a project chat: no project pick · ⏎ in the card accepts the draft as is, in that project', async () => {
  const { accepted, form } = await render({ projectId: 'p-chat' });
  expect(form.props['data-goal-asks']).toBe(0);
  expect(tree!.root.findAll((n) => n.props['data-elanous-goal-project'] !== undefined)).toHaveLength(0);
  const add = tree!.root.find((n) => n.type === 'input' && n.props['data-elanous-goal-add-check'] !== undefined);
  await act(async () => add.props.onKeyDown(key('Enter')));
  expect(accepted).toEqual([{ projectId: 'p-chat', doneWhen: draft }]);
});

test('no project: one pick, defaulting to the most recent project; ⏎ accepts there', async () => {
  const { accepted, form } = await render({ projectId: null });
  expect(form.props['data-goal-asks']).toBe(1);
  const select = tree!.root.find((n) => n.type === 'select');
  expect(select.props.value).toBe('p-new');
  await act(async () => form.props.onSubmit({ preventDefault() {} }));
  expect(accepted).toEqual([{ projectId: 'p-new', doneWhen: draft }]);
});

test('while the run is being started, «Just chat» and Esc do nothing', async () => {
  const { chats, form, accepted } = await render({ projectId: 'p-chat', busy: true });
  const justChat = tree!.root.find((n) => n.type === 'button' && n.props['data-elanous-goal-just-chat'] !== undefined);
  expect(justChat.props.disabled).toBe(true);
  await act(async () => justChat.props.onClick());
  await act(async () => form.props.onKeyDown(key('Escape')));
  await act(async () => form.props.onSubmit({ preventDefault() {} }));
  expect([chats(), accepted.length]).toEqual([0, 0]);
});

test('not busy: Esc hands the line to the chat', async () => {
  const { chats, form } = await render({ projectId: 'p-chat' });
  await act(async () => form.props.onKeyDown(key('Escape')));
  expect(chats()).toBe(1);
});

test('⏎ on the card itself (focused when it opens) accepts the draft; ⏎ on a button inside does not double-accept', async () => {
  const { accepted, form } = await render({ projectId: 'p-chat' });
  await act(async () => form.props.onKeyDown({ ...key('Enter'), target: 'form', currentTarget: 'form' }));
  expect(accepted).toEqual([{ projectId: 'p-chat', doneWhen: draft }]);
  await act(async () => form.props.onKeyDown({ ...key('Enter'), target: 'button', currentTarget: 'form' }));
  expect(accepted).toHaveLength(1);
});

test('two ⏎ before the page re-renders start one goal', async () => {
  const { accepted, form } = await render({ projectId: 'p-chat' });
  await act(async () => { form.props.onSubmit({ preventDefault() {} }); form.props.onSubmit({ preventDefault() {} }); });
  expect(accepted).toHaveLength(1);
});
