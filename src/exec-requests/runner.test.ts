import { parseWorldPolicy } from '../browser-world/policy.js';
import { StepLedger } from '../browser-world/receipts.js';
import { surfaceRows } from '../rtcu/run-surfaces.js';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecRequestRunner } from './runner.js';
import { ExecRequestStore } from './store.js';
import { trialDoor } from '../notices/trial-door.js';

const roots: string[] = [];
const doors: ReturnType<typeof trialDoor>[] = [];
afterEach(() => { for (const door of doors.splice(0)) door.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'exec-transition-'));
  roots.push(root);
  const door = trialDoor(root);
  doors.push(door);
  const store = new ExecRequestStore(root);
  return { root, store, runner: new ExecRequestRunner({ store, root }), told: (id: string) => door.door.list().filter(one => one.key === `exec-${id}`).map(one => [one.kind, one.n, one.url]) };
}
const tick = async () => { await Bun.sleep(10); };

test('plain question is answered once as a downloadable report, while missing inputs and null answers still fail', async () => {
  const { root, store } = fixture();
  let calls = 0;
  let title = '행사 준비 상황 알려줘';
  let reply: { title: string; text: string } | null = { title: 'CMO', text: '# 상황\n확인 필요' };
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [],
    plan: async () => [{ seat: 'CMO', title, graphId: '', inputs: {}, reason: 'CMO: 요청에 맞는 설치된 실행 그래프가 없습니다' }],
    answer: async () => { calls++; return reply; },
  });
  const question = runner.submit('행사 준비 상황 알려줘');
  for (let i = 0; i < 100 && store.get(question.id)?.status === 'planning'; i++) await tick();
  const done = runner.get(question.id)!;
  expect(done.status).toBe('done');
  expect(done.results).toHaveLength(1);
  expect(done.results[0]!.kind).toBe('report');
  const name = decodeURIComponent(done.results[0]!.url.split('/').at(-1)!);
  expect(readFileSync(runner.file(question.id, name)!, 'utf8')).toBe('# 상황\n확인 필요');
  expect(runner.get(question.id)?.results).toHaveLength(1);
  expect(calls).toBe(1);
  title = '인스타 피드 — 사진 파일 필요';
  const missing = runner.submit('인스타 피드');
  for (let i = 0; i < 100 && store.get(missing.id)?.status === 'planning'; i++) await tick();
  expect(store.get(missing.id)?.status).toBe('failed');
  expect(store.get(missing.id)?.seats[0]?.reason).toBe('CMO: 요청에 맞는 설치된 실행 그래프가 없습니다');
  expect(store.get(missing.id)?.seats[0]?.title).toBe(title);
  expect(calls).toBe(1);
  title = '질문'; reply = null;
  const nullAnswer = runner.submit('질문');
  for (let i = 0; i < 100 && store.get(nullAnswer.id)?.status === 'planning'; i++) await tick();
  expect(store.get(nullAnswer.id)?.status).toBe('failed');
  expect(calls).toBe(2);
});

test('multiple graphless questions account for every seat and retain a null answer failure', async () => {
  const { root, store } = fixture();
  const calls: string[] = [];
  let secondAnswers = true;
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [],
    plan: async () => [
      { seat: 'CMO', title: '행사 준비 상황', graphId: '', inputs: {}, reason: 'CMO: 요청에 맞는 설치된 실행 그래프가 없습니다' },
      { seat: 'COO', title: '일정 상황', graphId: '', inputs: {}, reason: 'COO: 요청에 맞는 설치된 실행 그래프가 없습니다' },
    ],
    answer: async (seat) => {
      calls.push(seat);
      return seat === 'COO' && !secondAnswers ? null : { title: seat, text: `# ${seat} 상황` };
    },
  });
  const request = runner.submit('행사와 일정 상황 알려줘');
  for (let i = 0; i < 100 && store.get(request.id)?.status === 'planning'; i++) await tick();
  const done = runner.get(request.id)!;
  expect(done.status).toBe('done');
  expect(done.seats.map(seat => seat.status)).toEqual(['done', 'done']);
  expect(done.results.map(result => result.seat)).toEqual(['CMO', 'COO']);
  expect(calls).toEqual(['CMO', 'COO']);

  secondAnswers = false;
  const partial = runner.submit('행사와 일정 상황 다시 알려줘');
  for (let i = 0; i < 100 && store.get(partial.id)?.status === 'planning'; i++) await tick();
  const failed = runner.get(partial.id)!;
  expect(failed.status).toBe('failed');
  expect(failed.seats.map(seat => seat.status)).toEqual(['done', 'failed']);
  expect(failed.seats[1]?.reason).toBe('COO: 요청에 맞는 설치된 실행 그래프가 없습니다');
  expect(failed.summary).toBe('COO: 요청에 맞는 설치된 실행 그래프가 없습니다');
  expect(failed.results.map(result => result.seat)).toEqual(['CMO']);
  expect(calls).toEqual(['CMO', 'COO', 'CMO', 'COO']);
});

test('a missing-input plan among graphless seats blocks the question shortcut and preserves both failures', async () => {
  const { root, store } = fixture();
  let answers = 0;
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [],
    plan: async () => [
      { seat: 'COO', title: '행사 준비 상황', graphId: '', inputs: {}, reason: 'COO: 요청에 맞는 설치된 실행 그래프가 없습니다' },
      { seat: 'CMO', title: '피드 — 사진 파일 필요', graphId: '', inputs: {}, reason: 'CMO: 사진 파일 필요' },
    ],
    answer: async () => { answers++; return { title: '답', text: '잘못된 답' }; },
  });
  const request = runner.submit('행사 상황과 사진 피드');
  for (let i = 0; i < 100 && store.get(request.id)?.status === 'planning'; i++) await tick();
  const failed = runner.get(request.id)!;
  expect(failed.status).toBe('failed');
  expect(failed.seats.map(seat => seat.reason)).toEqual([
    'COO: 요청에 맞는 설치된 실행 그래프가 없습니다', 'CMO: 사진 파일 필요',
  ]);
  expect(failed.results).toHaveLength(0);
  expect(answers).toBe(0);
});

test('a graphless draft without a missing-input marker is not mistaken for a plain question', async () => {
  const { root, store } = fixture();
  let answers = 0;
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [],
    plan: async () => [{ seat: 'CMO', title: '인스타 피드 초안', graphId: '', inputs: {}, reason: 'CMO: 요청에 맞는 설치된 실행 그래프가 없습니다' }],
    answer: async () => { answers++; return { title: '답', text: '잘못된 답' }; },
  });
  const request = runner.submit('인스타 피드 초안 만들어줘');
  for (let i = 0; i < 100 && store.get(request.id)?.status === 'planning'; i++) await tick();
  expect(store.get(request.id)?.status).toBe('failed');
  expect(store.get(request.id)?.seats[0]?.reason).toBe('CMO: 요청에 맞는 설치된 실행 그래프가 없습니다');
  expect(answers).toBe(0);
});

test('a question mixed with an unexecutable draft cannot mark the draft done', async () => {
  const { root, store } = fixture();
  let answers = 0;
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [],
    plan: async () => [
      { seat: 'COO', title: '행사 상황', graphId: '', inputs: {}, reason: 'COO: 요청에 맞는 설치된 실행 그래프가 없습니다' },
      { seat: 'CMO', title: '인스타 피드 초안', graphId: '', inputs: {}, reason: 'CMO: 요청에 맞는 설치된 실행 그래프가 없습니다' },
    ],
    answer: async () => { answers++; return { title: '답', text: '상황' }; },
  });
  const request = runner.submit('행사 상황 알려줘? 인스타 피드 초안도 만들어줘');
  for (let i = 0; i < 100 && store.get(request.id)?.status === 'planning'; i++) await tick();
  const failed = runner.get(request.id)!;
  expect(failed.status).toBe('failed');
  expect(failed.seats.map(seat => seat.status)).toEqual(['failed', 'failed']);
  expect(failed.seats[1]?.reason).toBe('CMO: 요청에 맞는 설치된 실행 그래프가 없습니다');
  expect(failed.summary).toContain('CMO: 요청에 맞는 설치된 실행 그래프가 없습니다');
  expect(answers).toBe(0);
});

test('a question mark in the middle cannot turn a graphless work item into a seat answer', async () => {
  const { root, store } = fixture();
  let answers = 0;
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [],
    plan: async () => [
      { seat: 'COO', title: '행사 상황', graphId: '', inputs: {} },
      { seat: 'CMO', title: '카드 만들어줘', graphId: '', inputs: {} },
    ],
    answer: async () => { answers++; return { title: '답', text: '상황' }; },
  });
  const request = runner.submit('행사 상황 알려줘? 카드 만들어줘');
  for (let i = 0; i < 100 && store.get(request.id)?.status === 'planning'; i++) await tick();
  expect(store.get(request.id)?.status).toBe('failed');
  expect(store.get(request.id)?.seats.map(seat => seat.status)).toEqual(['failed', 'failed']);
  expect(store.get(request.id)?.results).toHaveLength(0);
  expect(answers).toBe(0);
});

test('attached business card follows the graph execution path, not the seat answer path', async () => {
  const { root, store } = fixture();
  const photo = join(root, 'uploads', 'card.jpg');
  mkdirSync(join(root, 'uploads')); writeFileSync(photo, 'card');
  let answers = 0;
  let received: unknown;
  const runner = new ExecRequestRunner({ store, root,
    graphs: async () => [{ id: 'card-followup', title: 'Card', description: '', path: '/card.yaml', inputKeys: ['image'] }],
    plan: async (_text, attachments) => [{ seat: 'CMO', title: '초안', graphId: 'card-followup', inputs: { image: attachments![0]!.path } }],
    answer: async () => { answers++; return null; },
    run: (async (_path: string, opts: { input: unknown; runId: string }) => {
      received = opts.input;
      return { graphId: 'card-followup', runId: opts.runId, status: 'done', path: [], nodes: [], executed: 1, dryRun: false, statePath: '' };
    }) as typeof import('../graph-runner/runner.js').runGraph,
  });
  const request = runner.submit('명함 초안', [{ name: 'card.jpg', path: photo }]);
  for (let i = 0; i < 100 && store.get(request.id)?.status !== 'done'; i++) await tick();
  expect(received).toEqual({ image: photo });
  expect(store.get(request.id)?.attachments).toEqual([{ name: 'card.jpg', path: photo }]);
  expect(answers).toBe(0);
});

test('running → done, running → failed and planning → failed each call the person once; repeated aggregation does not', () => {
  const { root, store, runner, told } = fixture();
  const dir = join(root, 'graph-runs', 'report');
  mkdirSync(dir, { recursive: true });
  for (const [status, node] of [['done', { output: '{"summary":"완료 요약"}' }], ['failed', { error: '실패 이유' }]] as const) {
    const item = store.create('보고서 작성');
    item.status = 'running';
    item.seats = [{ seat: 'COO', title: '보고', status: 'running', graphId: 'report', runId: `run-${status}` }];
    store.save(item);
    writeFileSync(join(dir, `run-${status}.json`), JSON.stringify({ graphId: 'report', runId: `run-${status}`, status, path: [], nodes: [node] }));
    expect(runner.get(item.id)?.status).toBe(status);
    runner.get(item.id);
    expect(told(item.id)).toEqual([[`task_${status}`, 1, '/app/home/']]);
  }
  const planning = store.create('계획 실패');
  runner.reconcileInterrupted(); runner.reconcileInterrupted();
  expect(store.get(planning.id)?.status).toBe('failed');
  expect(told(planning.id)).toEqual([['task_failed', 1, '/app/home/']]);
});

test('a new approval waits once across repeat reads, is over when it is answered, and the end takes its place', () => {
  const { root, store, runner, told } = fixture();
  const item = store.create('게시 요청');
  item.status = 'running';
  item.seats = [{ seat: 'COO', title: '게시', status: 'running', graphId: 'publish', runId: 'run-approval' }];
  store.save(item);
  const dir = join(root, 'graph-runs', 'publish');
  mkdirSync(dir, { recursive: true });
  const run = (state: Record<string, unknown>) => writeFileSync(join(dir, 'run-approval.json'), JSON.stringify({ graphId: 'publish', runId: 'run-approval', path: ['publish'], nodes: [], ...state }));
  run({ status: 'awaiting-approval', pending: { nodeId: 'publish', message: '승인?', since: new Date().toISOString() } });
  expect(runner.get(item.id)?.approvals).toHaveLength(1);
  runner.get(item.id);
  expect(told(item.id)).toEqual([['task_waiting', 1, '/app/headquarters/']]);
  run({ status: 'running' });
  expect(runner.get(item.id)?.approvals).toHaveLength(0);
  expect(told(item.id)).toEqual([]);
  run({ status: 'done', path: [], nodes: [{ output: '{"summary":"게시 완료"}' }] });
  expect(runner.get(item.id)?.status).toBe('done');
  expect(told(item.id)).toEqual([['task_done', 1, '/app/home/']]);
});

// EXEC2 — 10-02 운영 실측: 맡긴 일 done 도 results 0 이었다(doc-draft·geo-check 가 `<graphId>/<runId>/` 에 파일을 쓰고 · geo-check 는 `report` 키 · 글만 낸 그래프는 버려짐).
function seatRun(root: string, store: ExecRequestStore, graphId: string, runId: string, run: Record<string, unknown>) {
  const item = store.create(`요청 ${runId}`);
  item.status = 'running';
  item.seats = [{ seat: 'CMO', title: '초안', status: 'running', graphId, runId }];
  store.save(item);
  const dir = join(root, 'graph-runs', graphId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ graphId, runId, path: [], ...run }));
  return { item, dir };
}

test('EXEC2: a file in the run\'s own <graphId>/<runId>/ directory and geo-check `report` become results and are served', () => {
  const { root, store, runner } = fixture();
  const runId = 'run-own-dir';
  const own = join(root, 'graph-runs', 'doc-draft', runId);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'draft.md'), '# 초안');
  const { item } = seatRun(root, store, 'doc-draft', runId, { status: 'done', nodes: [{ output: JSON.stringify({ outcome: 'ok', file: join(own, 'draft.md') }) }] });
  const got = runner.get(item.id)!;
  expect(got.results).toHaveLength(1);
  expect(got.results[0]).toMatchObject({ seat: 'CMO', kind: 'report' });
  const name = decodeURIComponent(got.results[0]!.url.split('/').pop()!);
  expect(runner.file(item.id, name)).toContain(join('doc-draft', runId, 'draft.md'));

  const geoId = 'run-geo';
  const geoDir = join(root, 'graph-runs', 'geo-check', geoId);
  mkdirSync(geoDir, { recursive: true });
  writeFileSync(join(geoDir, 'report.md'), '# GEO');
  const geo = seatRun(root, store, 'geo-check', geoId, { status: 'done', nodes: [{ output: JSON.stringify({ report: join(geoDir, 'report.md'), summary: '0/10' }) }] });
  expect(runner.get(geo.item.id)!.results).toHaveLength(1);
});

test('EXEC2: a sibling run\'s directory is still refused', () => {
  const { root, store, runner } = fixture();
  const other = join(root, 'graph-runs', 'doc-draft', 'run-other');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'draft.md'), '# 남의 것');
  const { item } = seatRun(root, store, 'doc-draft', 'run-mine', { status: 'done', nodes: [{ output: JSON.stringify({ outcome: 'ok', file: join(other, 'draft.md') }) }, { output: 'null' }] });
  // No file result from the sibling; text fallback has nothing either.
  expect(runner.get(item.id)!.results).toHaveLength(0);
});

test('EXEC2: a done graph that only answered in text gets one redacted report result; no output at all stays 0', () => {
  const { root, store, runner } = fixture();
  const { item } = seatRun(root, store, 'doc-draft', 'run-text', { status: 'done', nodes: [
    { output: JSON.stringify({ outcome: 'ok', markdown: '# 안내\n키 sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA 끝' }) }, { output: 'null' }] });
  const got = runner.get(item.id)!;
  expect(got.results).toHaveLength(1);
  expect(got.results[0]).toMatchObject({ kind: 'report', title: '초안' });
  const name = decodeURIComponent(got.results[0]!.url.split('/').pop()!);
  const served = runner.file(item.id, name)!;
  expect(served.endsWith(join('doc-draft', 'run-text.json.artifacts', 'result.md'))).toBe(true);
  const body = readFileSync(served, 'utf8');
  expect(body).toContain('# 안내');
  expect(body).not.toContain('sk-ant-api03-AAAA');
  runner.get(item.id);
  expect(runner.get(item.id)!.results).toHaveLength(1);

  const empty = seatRun(root, store, 'doc-draft', 'run-empty', { status: 'done', nodes: [{ output: JSON.stringify({ outcome: 'ok', words: 3 }) }] });
  expect(runner.get(empty.item.id)!.results).toHaveLength(0);
});

test('EXEC2: a failed run reports the failing node\'s error, not «그래프 런 failed»', () => {
  const { root, store, runner } = fixture();
  const { item } = seatRun(root, store, 'doc-draft', 'run-check-fail', { status: 'failed', nodes: [
    { output: JSON.stringify({ outcome: 'ok', markdown: '# x' }) },
    { output: JSON.stringify({ outcome: 'fail', error: '설치 명령 끝에 마침표가 붙었다' }) },
    { output: 'null' }] });
  expect(runner.get(item.id)!.seats[0]!.reason).toBe('설치 명령 끝에 마침표가 붙었다');
});

test('a request said on the watch lists the browser steps of the graph it started, under its own id', async () => {
  const { root, store } = fixture();
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [{ id: 'g', title: 'G', description: '', path: join(root, 'g.yaml') }],
    plan: async () => [{ seat: 'COO', title: 'Look', graphId: 'g', inputs: {} }],
    run: (async (_path: string, options: { runId: string }) => {
      new StepLedger(root, parseWorldPolicy()).completeRun(options.runId, 'node', 'about:blank');
      return { graphId: 'g', runId: options.runId, status: 'done', path: [], executed: 0, dryRun: false, statePath: '', nodes: [] };
    }) as never });
  const said = runner.submit('Look it up', undefined, 'watch');
  for (let i = 0; i < 100 && store.get(said.id)?.status !== 'done'; i++) await tick();
  expect(surfaceRows(root, said.id).map(row => row.surface).sort()).toEqual(['browser', 'watch']);
});

test('only a request from a device is thought over briefly, and there only its plan and its short text', async () => {
  const { root, store } = fixture(), heard: unknown[] = [];
  const graphs = ['short-text', 'long-report'].map(id => ({ id, title: id, description: '', path: join(root, `${id}.yaml`), ...(id === 'short-text' ? { brief: true } : {}) }));
  const runner = new ExecRequestRunner({ store, root, graphs: async () => graphs,
    plan: async (_text, _attachments, thinking) => { heard.push(['plan', thinking]); return graphs.map(g => ({ seat: 'COO', title: g.id, graphId: g.id, inputs: {} })); },
    callLLM: async (prompt, thinking) => { heard.push([prompt, thinking]); return ''; },
    run: (async (path: string, options: { runId: string; deps: { callLLM: (prompt: string) => Promise<string> } }) => {
      const graphId = path.endsWith('short-text.yaml') ? 'short-text' : 'long-report';
      await options.deps.callLLM(graphId);
      return { graphId, runId: options.runId, status: 'done', path: [], executed: 0, dryRun: false, statePath: '', nodes: [] };
    }) as never });
  for (const from of ['device', 'phone', undefined] as const) {
    heard.length = 0;
    const { id } = runner.submit('인사말과 보고서', undefined, from);
    for (let i = 0; i < 100 && store.get(id)?.status !== 'done'; i++) await tick();
    const brief = from === 'device' ? 'low' : undefined;
    expect(new Map(heard as [string, unknown][])).toEqual(new Map<string, unknown>([['plan', brief], ['short-text', brief], ['long-report', undefined]]));
  }
});

test('work given with a conversation is done there when no installed graph fits it, and never says «no graph»', async () => {
  const { root, store } = fixture(), ended = async (id: string) => { for (let i = 0; i < 100 && !['done', 'failed'].includes(store.get(id)?.status ?? ''); i++) await tick(); return store.get(id)!; };
  const asked: string[] = []; let said = 'Three orders.', plan: () => Promise<any[]> = async () => [{ seat: 'CTO', title: 'x', graphId: '', inputs: {}, reason: 'no graph' }];
  const runner = new ExecRequestRunner({ store, root, graphs: async () => [], plan: () => plan(), answer: async () => { throw new Error('nobody answers for a seat here'); } });
  const talk = async (text: string) => { asked.push(text); return { said, sessionId: 'talk-1' }; };
  const done = await ended(runner.submit('Look at the orders and sum them up', undefined, undefined, talk).id);
  expect(done).toMatchObject({ status: 'done', session: 'talk-1', seats: [{ status: 'done' }], results: [{ kind: 'report' }] }); expect(asked).toEqual(['Look at the orders and sum them up']);
  expect(readFileSync(runner.file(done.id, decodeURIComponent(done.results[0]!.url.split('/').at(-1)!))!, 'utf8')).toBe('Three orders.');
  plan = async () => { throw new Error('not a plan'); }; expect((await ended(runner.submit('Again', undefined, undefined, talk).id)).status).toBe('done');
  said = ' '; expect(await ended(runner.submit('Nothing', undefined, undefined, talk).id)).toMatchObject({ status: 'failed', summary: 'the answer was empty', session: 'talk-1', results: [] });
  const without = await ended(runner.submit('Look at the orders').id); expect(without.status).toBe('failed'); expect(asked).toHaveLength(3);
});
