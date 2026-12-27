// GOAL-RUN-SAYS — 12-24 Windows: Start, the card went away, the run died in its first second, and the chat stayed empty.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { closeGoalRun, goalRunOf, lastGoalRun, rememberGoalRun, startAgain, type StartedGoal } from '@/lib/goal-entry';
import { runEndWord } from '@/lib/work-canvas-board';
import { organEnd } from '../../../../../src/work-canvas/work-board';
import { ChatGoalRun, GoalRunCard } from './GoalRunCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const started: StartedGoal = { run: 'copilot-1', goal: '동네 빵집 홈페이지 만들어 줘', projectId: 'p1', doneWhen: [{ id: 'c1', kind: 'file', path: 'index.html' }], deliverable: 'index.html' };
const line = (run: string, seq: number, body: object) => ({ v: 1, run, seq, at: '2026-12-24T06:07:00.000Z', ...body });
const goal = (run: string) => line(run, 1, { type: 'goal', goal: started.goal, workdir: '/w/p1', git: false, mode: 'auto' });
const landed = (path: string, mime: string) => ({ path, bytes: 13858, sha256: 'a', preview: `/state/${path}`, mime });
const done = (run: string, seq: number, verdict: string, reason: string) => line(run, seq, { type: 'done', verdict, rounds: 0, turns: 0, humanAsks: 0, artifacts: [], reason });

function daemon(runs: Record<string, { events: unknown[]; active: boolean; error?: string | null } | 'gone'>, list: unknown[] = []) {
  const posts: Array<[string, unknown]> = [];
  const reads: string[] = [];
  const client = { fetchResponse: async (path: string) => { reads.push(path); return new Response('<html><body><h1>동네 빵집</h1></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }); }, fetchJson: async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') { posts.push([path, JSON.parse(init.body!)]); return { run: 'copilot-2' }; }
    if (path === '/v1/copilot/runs') return { runs: list };
    const run = /runs\/([^/]+)\/events/.exec(path)?.[1] ?? '';
    const got = runs[run];
    if (!got || got === 'gone') throw new Error('nexus 404: {"error":"run-not-found"}');
    return { run, error: null, ...got };
  } };
  return { posts, reads, client: client as never };
}
async function draw(client: never, row = started) {
  const next: StartedGoal[] = [];
  let closed = 0;
  await act(async () => { tree = create(<GoalRunCard client={client} started={row} onAgain={(s) => next.push(s)} onClose={() => { closed += 1; }} />); });
  const button = (name: string) => tree!.root.findAll((n) => n.type === 'button' && n.props[`data-elanous-goal-run-${name}`] !== undefined)[0];
  return { next, closed: () => closed, text: () => JSON.stringify(tree!.toJSON()), button };
}

test('a run that died at once: it says so in plain words, and «Try again» starts the same goal', async () => {
  const { client, posts } = daemon({ 'copilot-1': { events: [goal('copilot-1'), done('copilot-1', 2, 'failed', "stopped: EPERM: operation not permitted, symlink 'C:\\\\Users\\\\x'")], active: false } });
  const { text, button, next } = await draw(client);
  expect(text()).toContain('It could not start.');
  expect(text()).toContain('could not write a file');
  expect(text()).toContain('동네 빵집 홈페이지');
  expect(text()).not.toMatch(/EPERM|symlink|stopped:/);
  await act(async () => button('again')!.props.onClick());
  expect(posts).toEqual([['/v1/copilot/runs', { goal: started.goal, projectId: 'p1', doneWhen: (started as { doneWhen: unknown }).doneWhen, deliverable: 'index.html' }]]);
  expect(next).toEqual([{ ...started, run: 'copilot-2' }]);
});

test('a run that ended before its last check still says which file is there, and that it was not checked to the end', async () => {
  const file = line('copilot-1', 2, { type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: landed('index.html', 'text/html') });
  const ended = await draw(daemon({ 'copilot-1': { events: [goal('copilot-1'), file, done('copilot-1', 3, 'failed', 'check error: LLM API 402')], active: false } }).client);
  expect(ended.text()).toContain('is used up');
  expect(ended.text()).toContain('index.html');
  expect(ended.text()).toContain('not checked to the end');
  expect(ended.text()).not.toContain('/w/p1');
  expect(tree!.root.findAll((n) => n.props['data-elanous-goal-run-open'] !== undefined).length).toBeGreaterThan(0);
  expect(ended.button('again')).toBeDefined();
});

test('«Look at it» shows the made page itself, not the first file, and closes again; a run with nothing to show has no such button', async () => {
  const events = [goal('copilot-1'), line('copilot-1', 2, { type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: landed('index.html', 'text/html') }),
    line('copilot-1', 3, { type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: landed('notes.md', 'text/markdown') }), done('copilot-1', 4, 'done', 'done-when met')];
  const at = daemon({ 'copilot-1': { events, active: false } });
  const { button } = await draw(at.client);
  await act(async () => { button('open')!.props.onClick(); });
  expect(at.reads).toEqual(['/v1/copilot/runs/copilot-1/preview?seq=2']);
  const frame = tree!.root.findByType('iframe');
  expect(frame.props.srcDoc).toContain('동네 빵집');
  expect(frame.props.src).toBeUndefined();
  expect(frame.props.sandbox).toBe('allow-scripts');
  expect(frame.props.srcDoc.indexOf('Content-Security-Policy')).toBeLessThan(frame.props.srcDoc.indexOf('<html>'));
  await act(async () => { frame.props.onLoad(); });
  expect(tree!.root.findAllByType('iframe')).toHaveLength(1);
  await act(async () => { tree!.root.findByType('iframe').props.onLoad(); });
  expect(JSON.stringify(tree!.toJSON())).toContain('tried to go to another address');
  await act(async () => { tree!.root.findByProps({ 'data-elanous-made-file-close': true }).props.onClick(); });
  expect(tree!.root.findAllByType('iframe')).toHaveLength(0);
  await act(async () => tree!.unmount());
  const bare = await draw(daemon({ 'copilot-1': { events: [goal('copilot-1'), line('copilot-1', 2, { type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: landed('sheet.xlsx', 'application/octet-stream') }), done('copilot-1', 3, 'done', 'done-when met')], active: false } }).client);
  expect(bare.text()).toContain('sheet.xlsx');
  expect(bare.button('open')).toBeUndefined();
});

test('a made page shows the photos that were already in its folder; an address or a place outside is not asked for', async () => {
  const events = [goal('copilot-1'), line('copilot-1', 2, { type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: landed('site/index.html', 'text/html') }), done('copilot-1', 3, 'done', 'done-when met')];
  const reads: string[] = [];
  const at = daemon({ 'copilot-1': { events, active: false } });
  (at.client as { fetchResponse: unknown }).fetchResponse = async (path: string) => {
    reads.push(path);
    return path.includes('seq=') ? new Response('<html><body><img src="../photos/a.jpg"><img src="../../secret.jpg"><img src="https://x.test/b.jpg"><a href="notes.txt">n</a></body></html>', { headers: { 'content-type': 'text/html' } }) : new Response('photo', { headers: { 'content-type': 'image/jpeg' } });
  };
  const { button } = await draw(at.client);
  await act(async () => { button('open')!.props.onClick(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(reads).toEqual(['/v1/copilot/runs/copilot-1/preview?seq=2', '/v1/copilot/runs/copilot-1/preview?picture=photos%2Fa.jpg']);
  expect(tree!.root.findByType('iframe').props.srcDoc).toContain(`<img src="data:image/jpeg;base64,${btoa('photo')}">`);
});

test('a question about the work is answered in the card, in the language of the screen', async () => {
  const ask = line('copilot-1', 2, { type: 'needs-you', card: 'ask:copilot-1:1', questions: ['문 여는 시간은요?'], why: 'inner words' });
  const at = daemon({ 'copilot-1': { events: [goal('copilot-1'), ask], active: true } });
  const { text, button } = await draw(at.client);
  expect(text()).toContain('문 여는 시간은요?');
  expect([button('stop'), button('close')].map(Boolean)).toEqual([true, false]);
  expect(text()).not.toContain('inner words');
  await act(async () => { tree!.root.findByType('input').props.onChange({ target: { value: '오전 8시' } }); });
  await act(async () => { tree!.root.findByProps({ 'data-stage-needs-send': true }).props.onClick(); });
  expect(at.posts).toEqual([['/v1/copilot/runs/copilot-1/answer', { card: 'ask:copilot-1:1', note: expect.stringContaining('오전 8시') }]]);
});

test('a run in progress shows what was asked and that it is being made, with Stop; a made one says where it is', async () => {
  const at = daemon({ 'copilot-1': { events: [goal('copilot-1')], active: true } });
  const working = await draw(at.client);
  expect(working.text()).toContain('Making it…');
  expect(working.button('again')).toBeUndefined();
  await act(async () => working.button('stop')!.props.onClick());
  expect(at.posts[0]![0]).toBe('/v1/copilot/runs/copilot-1/cancel');
  await act(async () => tree!.unmount());
  const made = await draw(daemon({ 'copilot-1': { events: [goal('copilot-1'), done('copilot-1', 2, 'done', 'done-when met')], active: false } }).client);
  expect(made.text()).toContain('It is made.');
  expect(made.text()).not.toContain('/w/p1');
  await act(async () => made.button('close')!.props.onClick());
  expect(made.closed()).toBe(1);
});

test('after the app was closed: an empty chat shows the newest run of its project; put away once, it stays away; «Try again» keeps its checks', async () => {
  const now = Date.parse('2026-12-24T07:00:00.000Z');
  const row = (run: string, project: string | null, startedAt: string) => ({ run, goal: started.goal, project, startedAt });
  const list = [row('copilot-3', 'p2', '2026-12-24T06:30:00.000Z'), row('copilot-1', 'p1', '2026-12-24T06:07:00.000Z'), row('copilot-0', 'p1', '2026-12-20T06:07:00.000Z')];
  const rows = new Map<string, string>();
  const storage = { getItem: (k: string) => rows.get(k) ?? null, setItem: (k: string, v: string) => { rows.set(k, v); } };
  const checks = [{ id: 'c1', kind: 'file', path: 'index.html' }];
  const clarified = line('copilot-1', 2, { type: 'clarified', doneWhen: checks, deliverable: 'index.html', constraints: [], questions: [] });
  const at = daemon({ 'copilot-1': { events: [goal('copilot-1'), clarified, done('copilot-1', 3, 'failed', 'stopped')], active: false } }, list);
  expect((await lastGoalRun(at.client, storage, 'p1', now))?.run).toBe('copilot-1');
  expect((await lastGoalRun(at.client, storage, null, now))?.run).toBe('copilot-3');
  expect(await lastGoalRun(at.client, storage, null, now + 48 * 3_600_000)).toBeNull();
  expect(await lastGoalRun(at.client, storage, 'p9', now)).toBeNull();
  await act(async () => { tree = create(<ChatGoalRun client={at.client} sessionId="s9" first={null} lookFor={{ project: 'p1' }} />); });
  expect(JSON.stringify(tree!.toJSON())).toContain('동네 빵집');
  await act(async () => tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-goal-run-again'] !== undefined)[0]!.props.onClick());
  expect(at.posts.at(-1)![1]).toMatchObject({ projectId: 'p1', doneWhen: checks, deliverable: 'index.html' });
  closeGoalRun(storage, 'copilot-1');
  expect(await lastGoalRun(at.client, storage, 'p1', now)).toBeNull();
});

test('a run this computer no longer has draws nothing', async () => {
  expect((await draw(daemon({ 'copilot-1': 'gone' }).client)).text()).toBe('null');
});

test('the started goal is kept per conversation; a broken row is nothing; a practice goal is started again as a practice', async () => {
  const rows = new Map<string, string>();
  const storage = { getItem: (k: string) => rows.get(k) ?? null, setItem: (k: string, v: string) => { rows.set(k, v); }, removeItem: (k: string) => { rows.delete(k); } };
  rememberGoalRun(storage, 's1', started);
  expect(goalRunOf(storage, 's1')).toEqual(started);
  expect(goalRunOf(storage, 's2')).toBeNull();
  rememberGoalRun(storage, 's1', null);
  expect(goalRunOf(storage, 's1')).toBeNull();
  storage.setItem('elanous.goal.run.s3', '{');
  expect(goalRunOf(storage, 's3')).toBeNull();
  const { client, posts } = daemon({});
  await startAgain(client, { run: 'copilot-1', goal: 'g', projectId: 'p1', practice: 'mice' });
  expect(posts).toEqual([['/v1/copilot/runs', { practice: 'mice', projectId: 'p1' }]]);
});

test('the Work panel never calls a run that made nothing «Finished»', () => {
  const word = (reason: string | undefined, dissolved = true) => runEndWord(false, { dissolved, end: dissolved ? organEnd(reason) : null }).word;
  expect(word('needs-you: waiting on the person')).toBe('Waiting for your answer');
  expect(word('failed: stopped')).toBe('Not finished');
  expect(word('done: done-when met')).toBe('Finished');
  expect(word(undefined, false)).toBe('Paused');
  expect(runEndWord(true, null).word).toBe('Live');
});
