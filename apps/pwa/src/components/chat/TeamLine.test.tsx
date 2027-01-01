import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { screenWords } from '@/lib/screen-words';
import { teamSays } from '@/lib/words/terminal-team';
import { TeamLine } from './TeamLine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => { tree?.unmount(); }); tree = undefined; });

type Line = Record<string, unknown>;
const RUN = 'team-run-1';
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const joined = (id: string, name: string, role = 'member'): Line => ({ type: 'member.joined', member: { id, name, role } });
const team = [{ type: 'organ.formed', title: 'debate' }, joined('lead', 'Elanous', 'captain'), joined('m1', 'alice'), joined('m2', 'bob')];

/** A service with one run. `say` adds lines (a number = seconds ago) and wakes the page. */
async function chat(first: [number, Line][], open = true, props: Partial<Parameters<typeof TeamLine>[0]> = {}, onTerminals: (body: unknown) => unknown = () => {}) {
  const events: Line[] = [], asked: string[] = [], waiting: (() => void)[] = [], stopSentences = { current: [] as readonly string[] };
  let going = open;
  const add = (rows: [number, Line][]) => { for (const [seconds, line] of rows) events.push({ ...line, seq: events.length + 1, gen: 1, at: ago(seconds) }); };
  add(first);
  const row = () => ({ organ: RUN, title: null, project: null, gen: 1, lastSeq: events.length, lastAt: events.at(-1)?.at ?? null, dissolved: events.some((line) => line.type === 'organ.dissolved') });
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/v1/terminal-teams') return { ok: true, ...onTerminals(JSON.parse(String(init?.body))) as object };
    if (path.endsWith('/stop')) return { ended: ['alice'], left: [] };
    if (path.includes('/events')) await new Promise<void>((resolve, reject) => { setTimeout(resolve, 1); init?.signal?.addEventListener('abort', () => reject(new Error('gone')), { once: true }); }); // a real service takes a moment
    if (path.includes('/events')) return { events: events.filter((line) => Number(line.seq) > Number(/after=(\d+)/.exec(path)![1])), lastSeq: events.length };
    if (path.includes('after=')) await new Promise<void>((resolve, reject) => { waiting.push(resolve); init?.signal?.addEventListener('abort', () => reject(new Error('gone')), { once: true }); });
    return { organs: [row()], version: events.length, open: going ? [RUN] : [], line: { showAfterMs: 8000, quietAfterMs: 60000 }, stopSentences: ['멈춰'] };
  } };
  // The page begins to ask when `act` has ended: its answers are awaited in rounds of their own.
  const step = async (run: () => void) => { await act(async () => { run(); }); for (let round = 0; round < 3; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); };
  await step(() => { tree = create(<TeamLine client={client as never} sessionId="chat 1" busy stopSentences={stopSentences} {...props} />); });
  const find = (el: string) => tree!.root.findAll((node) => node.props['data-el'] === el && typeof node.type === 'string');
  return { asked, stopSentences, find, state: () => find('chat.team')[0]?.props['data-state'] as string | undefined,
    said: () => find('chat.team')[0]?.findByProps({ role: 'status' }).children.join('') ?? null,
    say: (rows: [number, Line][], still = true) => step(() => { add(rows); going = still; waiting.shift()?.(); }),
    press: (el: string) => step(() => { find(el)[0]!.props.onClick(); }) };
}

test('no line before a member began, none for a team of six seconds, and the counts are those of the record', async () => {
  const page = await chat(team.map((line) => [30, line]));
  expect(page.state()).toBeUndefined();
  await page.say([[6, { type: 'node.started', elan: 'm1', node: 'one' }]]);
  expect(page.state()).toBeUndefined();
  await act(async () => { tree!.unmount(); });
  const later = await chat([...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }], [19, { type: 'member.waiting', member: 'm2', node: 'two' }]]);
  expect(later.state()).toBe('working');
  expect(later.said()).toBe(' · 1 at work · 1 waiting');
  await later.say([[2, { type: 'node.done', elan: 'm1', node: 'one' }], [1, { type: 'node.started', elan: 'm2', node: 'two' }]]);
  expect(later.said()).toBe(' · 1 at work · 1 finished');
  await later.press('chat.team.unfold');
  // A row keeps its place, whatever its member does.
  expect(later.find('chat.team.member').map((row) => row.props['data-state'])).toEqual(['done', 'working']);
});

test('the answer that is still written after the team is over is stopped on the same line', async () => {
  const stoppable: boolean[] = [];
  let ended = 0;
  const page = await chat([...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }]], true, { onStopAnswer: () => { ended += 1; }, onStoppable: (yes) => { stoppable.push(yes); } });
  await page.press('chat.team.stop');
  expect(ended).toBe(0); // while the team works this is the stop of the team
  await page.say([[1, { type: 'team.stopped', ended: ['alice'], left: [] }], [0, { type: 'organ.dissolved', outcome: 'cancelled' }]], false);
  expect([page.state(), page.find('chat.team.stop').length, page.find('chat.team.away').length]).toEqual(['stopped', 1, 0]);
  expect(page.said()).toEndWith(' · putting the answer together');
  expect(stoppable).toEqual([true]);
  await page.press('chat.team.stop');
  expect(ended).toBe(1);
});

test('«Show» opens the stage of this run and «Stop» ends this run; a typed «멈춰» is known only while it works', async () => {
  const opened: unknown[] = [], stoppable: boolean[] = [];
  const page = await chat([...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }]], true, { shown: null, onShow: (organ) => { opened.push(organ); }, onStoppable: (yes) => { stoppable.push(yes); } });
  expect(page.stopSentences.current).toEqual(['멈춰']);
  await page.press('chat.team.show');
  expect(opened).toEqual([RUN]);
  expect(stoppable).toEqual([true]);
  await page.press('chat.team.stop');
  expect(page.asked).toContain(`POST /v1/organs/${RUN}/stop`);
  await page.say([[1, { type: 'node.failed', elan: 'm1', node: 'one', stopped: true }], [1, { type: 'team.stopped', ended: ['alice'], left: [] }], [0, { type: 'organ.dissolved', outcome: 'cancelled' }]], false);
  expect(page.state()).toBe('stopped');
  expect(page.stopSentences.current).toEqual([]);
  expect(stoppable).toEqual([true, false]);
  expect(page.find('chat.team.show')).toHaveLength(0);
  await page.press('chat.team.away');
  expect(page.state()).toBeUndefined();
  // An open stage has its own way back: the line shows no second one.
  const open = await chat([...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }]], true, { shown: RUN, onShow() {} });
  expect([open.find('chat.team.show').length, open.find('chat.team.stop').length]).toEqual([0, 1]);
});

test('a member that did not end is named, a question turns the line red, silence and a cut are said', async () => {
  const working: [number, Line][] = [...team.map((line): [number, Line] => [300, line]), [200, { type: 'node.started', elan: 'm2', node: 'one' }]];
  const left = await chat([...working, [1, { type: 'team.stopped', ended: [], left: ['bob'] }]]);
  await left.say([[0, { type: 'organ.dissolved', outcome: 'cancelled' }]], false);
  expect(left.said()).toBe(' · Stopped, but bob still work');
  await act(async () => { tree!.unmount(); });
  const typed = await chat([...working, [2, { type: 'team.stopped', ended: [], left: [], kept: ['bob'] }], [1, { type: 'node.failed', elan: 'm2', node: 'one', stopped: true }]]);
  await typed.say([[0, { type: 'organ.dissolved', outcome: 'cancelled' }]], false);
  expect(typed.said()).toBe(' · Stopped · left as it is, because you are using it: bob');
  await act(async () => { tree!.unmount(); });
  const quiet = await chat(working);
  expect(quiet.said()).toBe(' · 1 at work · 1 waiting · no news for a while');
  await quiet.say([[0, { type: 'human.needed', elan: 'm2', ask: 'Which day?' }]]);
  expect(quiet.state()).toBe('asks');
  expect(quiet.said()).toBe(' · 1 asking · 1 waiting');
  expect(quiet.find('chat.team.asks')[0]!.children.join('')).toBe('bob is asking you: Which day?');
  await quiet.say([[0, { type: 'human.replied', elan: 'm2' }]], false);
  expect(quiet.state()).toBe('cut');
});

test('a run that ended before the page looked is the past, and a quiet chat asks once', async () => {
  const past = await chat([...team.map((line): [number, Line] => [300, line]), [200, { type: 'node.started', elan: 'm1', node: 'one' }], [100, { type: 'organ.dissolved', outcome: 'done' }]], false);
  expect(past.state()).toBeUndefined();
  await act(async () => { tree!.unmount(); });
  const idle = await chat([], false, { busy: false });
  expect(idle.asked).toEqual(['GET /v1/organs?chat=chat%201']);
});

test('a team in terminals: its reason, the way into each terminal, and the ended ones go only when the person says so', async () => {
  const sent: unknown[] = [], inTerminal = (id: string, name: string): Line => ({ type: 'member.joined', member: { id, name, role: 'member', body: 'terminal' } });
  const page = await chat([[30, joined('lead', 'Elanous', 'captain')], [30, inTerminal('m1', 'make')], [30, inTerminal('m2', 'check')],
    [20, { type: 'node.started', elan: 'm1', node: 'one' }], [19, { type: 'member.waiting', member: 'm2', node: 'two', why: 'its line may hold text that is not sent yet' }]], true, {}, (body) => { sent.push(body); return (body as { do: string }).do === 'ended' ? { ended: [{ name: 'make', terminalId: 'a' }] } : {}; });
  await page.press('chat.team.unfold');
  expect(page.find('chat.team.member')[1]!.findAllByType('p')[0]!.children.filter((part) => typeof part === 'string').join('')).toContain('its line may hold text that is not sent yet');
  await page.say([[1, { type: 'member.asks', member: 'm2', node: 'two', ask: 'May I run it?' }]]);
  expect(page.state()).toBe('asks');
  await page.press('chat.team.enter');
  expect(sent).toEqual([{ session: 'chat 1', team: '1', do: 'show', member: 'check' }]);
  expect(page.find('chat.team.away')).toHaveLength(0);
  await page.say([[0, { type: 'node.done', elan: 'm1', node: 'one' }], [0, { type: 'node.done', elan: 'm2', node: 'two' }], [0, { type: 'organ.dissolved', outcome: 'done' }]], false);
  await page.press('chat.team.away');
  expect(sent.at(-1)).toEqual({ session: 'chat 1', team: '1', do: 'ended' });
  // Nothing is closed by the first press: the names are shown, and the person says it.
  expect(page.find('chat.team.offer')[0]!.findByType('p').children.join('')).toBe('Close its finished terminals too? make');
  await page.press('chat.team.offer-close');
  expect(sent.at(-1)).toEqual({ session: 'chat 1', team: '1', do: 'close-ended', terminals: ['a'] });
  expect(page.state()).toBeUndefined();
});

test('a chat that is opened after a restart says that its team was cut off, until the person puts it away', async () => {
  const lines: [number, Line][] = [[30, { type: 'member.joined', member: { id: 'm1', name: 'make', role: 'member', body: 'terminal' } }], [29, { type: 'node.started', elan: 'm1', node: 'one' }],
    [1, { type: 'node.failed', elan: 'm1', node: 'one', stopped: true, why: 'Elanous was started again' }], [1, { type: 'team.cut-off' }]];
  const page = await chat(lines, true, { busy: false });
  expect([page.state(), page.said()]).toEqual(['cut', ' · cut off when Elanous was started again · 1 stopped']);
  expect(page.find('chat.team.stop')).toHaveLength(0);
  await page.press('chat.team.away');
  expect(page.asked).toContain(`POST /v1/organs/${RUN}/stop`);
  expect(page.state()).toBeUndefined();
  // A chat without a team asks once and then no more.
  const quiet = await chat(lines, false, { busy: false });
  expect([quiet.state(), quiet.asked.length]).toEqual([undefined, 1]);
});

test('between two parts everybody has finished, but the team is not over: its button stays the stop of the team', async () => {
  let answers = 0;
  const page = await chat([...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }], [18, { type: 'node.started', elan: 'm2', node: 'two' }]], true, { onStopAnswer: () => { answers += 1; } });
  const button = () => ['stop', 'away'].flatMap((name) => page.find(`chat.team.${name}`)).map((row) => row.children.at(-1));
  await page.say([[2, { type: 'node.done', elan: 'm1', node: 'one' }], [1, { type: 'node.done', elan: 'm2', node: 'two' }]]);
  expect([page.said(), button()]).toEqual([' · 2 finished', ['Stop']]);
  await page.press('chat.team.stop');
  expect([answers, page.asked.filter((one) => one.endsWith('/stop')).length]).toEqual([0, 1]);
  await page.say([[0, { type: 'organ.dissolved', outcome: 'done' }]], false);
  expect([page.said(), button()]).toEqual([' · 2 finished · putting the answer together', ['Stop the answer']]);
  await page.press('chat.team.stop');
  expect(answers).toBe(1);
});

test('who cannot sign in stands on a row of its own, also when the team is over', async () => {
  const page = await chat([...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }], [10, { type: 'node.failed', elan: 'm1', node: 'one', why: 'it cannot sign in' }], [9, { type: 'node.started', elan: 'm2', node: 'two' }]]);
  const said = () => page.find('chat.team.sign-in').map((row) => row.children.join(''));
  expect(said()).toEqual(['alice cannot sign in. Open its terminal and sign in there, then ask again.']);
  await page.say([[1, { type: 'node.done', elan: 'm2', node: 'two' }], [0, { type: 'organ.dissolved', outcome: 'failed' }]], false);
  expect(said()).toHaveLength(1);
});

test('what a member asks stands in the words of the page, a place that was left out too', () => {
  const korean = (text: string) => teamSays(text, (word) => screenWords(word, true));
  expect(korean('작업 폴더 밖의 (a file elsewhere) 에 적어도 될까요?')).toBe('작업 폴더 밖의 (다른 곳의 파일) 에 적어도 될까요?');
  expect(korean('May it work in this folder?')).toBe('이 폴더를 믿고 일해도 될까요? 터미널에서 답해 주세요');
  expect(teamSays('a note in (a file elsewhere)', (word) => word)).toBe('a note in (a file elsewhere)');
});

test('after a new start of the app a team at work brings its folded chat into sight, once; on the page of the chat nothing moves', async () => {
  const world = globalThis as unknown as Record<string, unknown>, before = { document: world.document, window: world.window };
  const kept = new Map<string, string>(), asked: unknown[] = [];
  let space = 'terminal';
  world.document = { querySelector: (what: string) => (what === `[data-desktop-space="${space}"]` ? {} : null) };
  world.window = { sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } }, dispatchEvent: (event: CustomEvent) => { asked.push(event.detail); return true; } };
  try {
    const rows = [...team.map((line): [number, Line] => [30, line]), [20, { type: 'node.started', elan: 'm1', node: 'one' }] as [number, Line]];
    await chat(rows);
    expect(asked).toEqual([{ side: 'right', shown: true }]);
    await act(async () => { tree!.unmount(); });
    await chat(rows); // the page is loaded again in the same window: the person may have folded it
    expect(asked.length).toBe(1);
    await act(async () => { tree!.unmount(); });
    kept.clear(); space = 'chat';
    await chat(rows);
    expect(asked.length).toBe(1);
    await act(async () => { tree!.unmount(); });
    space = 'terminal';
    await chat([...rows, [1, { type: 'organ.dissolved', outcome: 'done' }]], false);
    expect(asked.length).toBe(1);
  } finally { await act(async () => { tree?.unmount(); }); tree = undefined; Object.assign(world, before); }
});
