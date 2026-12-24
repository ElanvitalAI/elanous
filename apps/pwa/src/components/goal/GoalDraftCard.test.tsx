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

// 12-24 Windows class PC: no project at all, so «Start» stayed grey; and «New project» inside the card reloaded the whole page
// (a form inside the card's form: the browser stops the inner submit before React can prevent it).
async function renderWithoutProjects(answer: (name: string) => { status: number; body: unknown }) {
  const accepted: GoalDraftAccept[] = [];
  const asked: string[] = [];
  const client = { fetchJson: async () => ({}), fetchResponse: async (path: string, init?: { method?: string; body?: string }) => {
    if (path !== '/v1/projects' || init?.method !== 'POST') return new Response('{}');
    const body = JSON.parse(init.body!) as { name: string; newFolder: boolean };
    expect(body.newFolder).toBe(true);
    asked.push(body.name);
    const said = answer(body.name);
    return new Response(JSON.stringify(said.body), { status: said.status });
  } };
  await act(async () => {
    tree = create(
      <DaemonContext.Provider value={{ client } as never}>
        <GoalDraftCard goal="동네 빵집 홈페이지 만들어 줘" draft={draft} deliverable="index.html" projectId={null} projects={[]}
          desktop busy={false} error="" onAccept={(a) => accepted.push(a)} onChat={() => {}} />
      </DaemonContext.Provider>,
    );
  });
  const start = () => tree!.root.find((n) => n.type === 'button' && n.props['data-elanous-goal-accept'] !== undefined);
  const card = () => tree!.root.find((n) => n.type === 'form');
  return { accepted, asked, start, card };
}

test('no project on this computer: Start is open, says which folder it makes, and starts there; a taken name is left alone', async () => {
  const { accepted, asked, start, card } = await renderWithoutProjects((name) => name === '동네 빵집 홈페이지'
    ? { status: 409, body: { error: 'folder_exists', path: '/home/x/Elanous/동네 빵집 홈페이지' } }
    : { status: 201, body: { project: { id: 'p-made', name, primaryFolder: `/home/x/Elanous/${name}` } } });
  expect(start().props.disabled).toBe(false);
  expect(JSON.stringify(tree!.toJSON())).toContain('New folder «동네 빵집 홈페이지»');
  await act(async () => { card().props.onSubmit({ preventDefault() {} }); card().props.onSubmit({ preventDefault() {} }); });
  expect(asked).toEqual(['동네 빵집 홈페이지', '동네 빵집 홈페이지 2']);
  expect(accepted).toEqual([{ projectId: 'p-made', doneWhen: draft, projectName: '동네 빵집 홈페이지 2' }]);
});

test('the folder could not be made: the card stays with the reason and can be started again', async () => {
  let refuse = true;
  const { accepted, start, card } = await renderWithoutProjects((name) => refuse ? { status: 500, body: { error: 'mkdir_failed' } } : { status: 201, body: { project: { id: 'p2', name } } });
  await act(async () => card().props.onSubmit({ preventDefault() {} }));
  expect(accepted).toEqual([]);
  expect(tree!.root.findAll((n) => n.props.role === 'alert')).toHaveLength(1);
  expect(start().props.disabled).toBe(false);
  refuse = false;
  await act(async () => card().props.onSubmit({ preventDefault() {} }));
  expect(accepted).toHaveLength(1);
});

test('«New project» in the card: no form inside the form, and neither its button nor ⏎ in the name starts the goal', async () => {
  const { accepted, asked } = await renderWithoutProjects((name) => ({ status: 201, body: { project: { id: `p-${name}`, name, primaryFolder: `/w/${name}` } } }));
  const open = () => tree!.root.find((n) => n.type === 'button' && n.props['aria-expanded'] !== undefined);
  const nameBox = () => tree!.root.find((n) => n.type === 'input' && n.props['data-elanous-new-project-name'] !== undefined);
  await act(async () => open().props.onClick());
  expect(tree!.root.findAllByType('form')).toHaveLength(1);
  const create_ = () => tree!.root.find((n) => n.type === 'button' && n.props['data-elanous-new-project-create'] !== undefined);
  expect(create_().props.type).toBe('button');
  await act(async () => nameBox().props.onChange({ target: { value: '가게' } }));
  let stopped = 0;
  const enter = (isComposing: boolean) => ({ key: 'Enter', preventDefault() { stopped += 1; }, stopPropagation() { stopped += 1; }, nativeEvent: { isComposing } });
  await act(async () => nameBox().props.onKeyDown(enter(true)));
  expect(asked).toEqual([]);
  await act(async () => nameBox().props.onKeyDown(enter(false)));
  expect(asked).toEqual(['가게']);
  expect(stopped).toBe(2);
  expect(tree!.root.findByType('select').props.value).toBe('p-가게');
  expect(accepted).toEqual([]);
});
