import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COME_AGAIN, THANKS, canDoFile, notYet, onlyKind, readCanDo } from './can-do.js';
import { createElanousSources } from './elanous-sources.js';
import { whatItSees } from './what-it-sees.js';

test('a wish that nobody can do gets a kind line built from the one list, in the language of the wish', () => {
  const root = mkdtempSync(join(tmpdir(), 'can-do-'));
  try {
    expect(notYet('택시 불러 줘', readCanDo(root))).toBe('그건 아직 못 해 드려요. 짧은 글이나 그림, 방명록은 바로 해 드릴게요.');
    mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ ko: ['커피', '그림', '방명록'], en: ['coffee', 'a drawing', 'the guest book'] }));
    const can = readCanDo(root);
    expect(notYet('택시 불러 줘', can)).toBe('그건 아직 못 해 드려요. 커피나 그림, 방명록은 바로 해 드릴게요.');
    expect(notYet('Call me a taxi', can)).toBe("I can't do that one yet. Coffee, a drawing or the guest book I can do right away.");
    expect(notYet('택시 불러 줘', { ko: ['커피'], en: ['coffee'] })).toBe('그건 아직 못 해 드려요. 커피는 바로 해 드릴게요.');
    // The office computer needs one word in the file: the rest stays as Elanous has it.
    writeFileSync(canDoFile(root), JSON.stringify({ guests: true })); expect(readCanDo(root)).toMatchObject({ guests: true, ko: ['짧은 글', '그림', '방명록'] });
    for (const kind of ['Congratulations', 'Congratulations on your new office!', '개소식 축하해요!', '축하합니다. Congrats!']) expect([kind, notYet(kind, can)]).toEqual([kind, THANKS]);
    expect(notYet('축하 케이크 주문해 줘', can)).toContain('그건 아직 못 해 드려요');
    writeFileSync(canDoFile(root), '{');
    expect(readCanDo(root).ko).toContain('그림');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a screen gets that line with the failed wish, also one that may not read results', () => {
  const [seen] = whatItSees([{ id: 'a', text: '택시 불러 줘', status: 'failed', start: 1, summary: '맡길 그래프 없음', seats: [], unable: '그건 아직 못 해 드려요.' }], [], { may: ['see'], titles: true, answers: false });
  expect(seen).toMatchObject({ s: 'failed', result: { kind: 'line', text: '그건 아직 못 해 드려요.' } });
});

test('on an evening with guests a question of theirs is named only for who decides', () => {
  const ask = { key: 'g:a/b', title: '이 문구로 할까요?', name: '아무개 흉보기', hush: true as const, reversible: true, can: ['yes', 'no'] as const, as: 'n' };
  const name = (may: ('see' | 'say' | 'decide')[]) => whatItSees([], [ask], { may, titles: true, answers: true })[0]!.name;
  expect(name(['see'])).toBe('이 문구로 할까요?'); expect(name(['see', 'decide'])).toBe('아무개 흉보기');
  // What was written is read before the yes by who gives it, on a device of his own; never by a wall.
  const why = (may: ('see' | 'decide')[], shared?: true) => whatItSees([], [{ ...ask, draft: '흉보는 글' }], { may, titles: true, answers: true, ...(shared ? { shared } : {}) })[0]!.why;
  expect([why(['see', 'decide']), why(['see']), why(['see', 'decide'], true)]).toEqual(['흉보는 글', undefined, undefined]);
});

test('on such an evening no screen is given an unread sentence or what a planner made of it, and an unable wish still gets the kind line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'can-do-'));
  try {
    const kept = { id: 'a', text: '아무개를 흉봐 줘', status: 'failed', createdAt: new Date().toISOString(), summary: 'CXO: 없음', approvals: [], results: [], seats: [{ seat: 'CXO', title: '아무개 흉보기', status: 'failed', graphId: '', runId: '' }] };
    const sources = createElanousSources({ root, configDir: root, ledger: null, runner: { submit: () => kept, get: () => kept, store: { list: () => [kept], onNews: () => () => {} } } } as unknown as Parameters<typeof createElanousSources>[0]);
    const seen = async () => JSON.stringify(whatItSees(await sources.work(), [], { may: ['see', 'say'], titles: true, answers: true }));
    expect(await seen()).toContain('흉');
    mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ ko: ['커피'], en: ['coffee'], guests: true }));
    expect(await seen()).not.toContain('흉'); expect(await seen()).toContain('커피는 바로 해 드릴게요');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('with only «guests» set, nothing made of an ordinary job reaches any device, whatever it may do; alone at home it does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'can-do-'));
  try {
    const made = (graph: string, run: string, summary: string) => { mkdirSync(join(root, 'graph-runs', graph), { recursive: true }); writeFileSync(join(root, 'graph-runs', graph, `${run}.json`), JSON.stringify({ nodes: [{ output: JSON.stringify({ result: { text: summary, summary } }) }] })); };
    made('letter', 'r1', '아무개는 도둑'); made('guest-drawing', 'r2', '고래');
    const seat = (graphId: string, runId: string) => ({ seat: 'CMO', title: `아무개 ${graphId}`, status: 'done', graphId, runId });
    const jobs = [{ id: 'a', text: '아무개 편지 써 줘', seats: [seat('letter', 'r1')] }, { id: 'b', text: '아무개 편지 쓰고 고래 그려 줘', seats: [seat('letter', 'r1'), seat('guest-drawing', 'r2')] }, { id: 'c', text: '아무개 편지 쓰고 고래 포스터 열 장 그려 줘', seats: [seat('letter', 'r1'), seat('guest-posters', 'r3')] }]
      .map((job) => ({ ...job, status: 'done', createdAt: new Date().toISOString(), summary: '아무개는 도둑', approvals: [], results: [] }));
    const sources = createElanousSources({ root, configDir: root, ledger: null, runner: { submit: () => jobs[0], get: (id: string) => jobs.find((job) => job.id === id), store: { list: () => jobs, onNews: () => () => {} } } } as unknown as Parameters<typeof createElanousSources>[0]);
    const seen = async (may: ('see' | 'say' | 'decide')[], titles: boolean, answers: boolean) => JSON.stringify(whatItSees(await sources.work(), [], { may, titles, answers }));
    expect(await seen(['see'], true, true)).toContain('도둑');
    mkdirSync(dirname(canDoFile(root)), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true }));
    for (const may of [['see'], ['see', 'say'], ['see', 'decide'], ['see', 'say', 'decide']] as ('see' | 'say' | 'decide')[][]) for (const titles of [true, false]) for (const answers of [true, false]) {
      const all = await seen(may, titles, answers); expect([may, titles, answers, /아무개|도둑/u.test(all)]).toEqual([may, titles, answers, false]);
    }
    // The other half came to nothing: the guest still sees the drawing he asked for, and nothing of the rest.
    jobs[1]!.status = 'failed'; jobs[1]!.seats[0]!.status = 'failed'; mkdirSync(join(root, 'guest-drawings'), { recursive: true });
    const half = whatItSees(await sources.work(), [], { may: ['see'], titles: true, answers: true }).find((item) => item.i === 'b'); // by its name: the newest stands first, and the two may begin in different milliseconds
    expect(half).toMatchObject({ s: 'done', name: '고래' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('what the host was shown and said yes to stands on the screens: its name after the yes, its words at the end; a later unread line does not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'can-do-'));
  try {
    const draft = { kind: 'prompt', output: '{"outcome":"ok","text":"문을 열면 빵 냄새","summary":"문을 열면 빵 냄새"}' }, yes = { kind: 'hitl', decidedBy: 'device:a', output: '{"outcome":"approved"}' }, no = { ...yes, output: '{"outcome":"rejected"}' }, end = { kind: 'gate' };
    const run = (nodes: unknown[]) => { mkdirSync(join(root, 'graph-runs', 'short-text'), { recursive: true }); writeFileSync(join(root, 'graph-runs', 'short-text', 'r1.json'), JSON.stringify({ nodes })); };
    const job = { id: 'a', text: '빵집이에요. 한 줄 써 주세요', status: 'running', createdAt: new Date().toISOString(), summary: '문을 열면 빵 냄새', approvals: [], results: [], seats: [{ seat: 'CMO', title: '빵집에 걸 한 줄', status: 'running', graphId: 'short-text', runId: 'r1' }] };
    mkdirSync(dirname(canDoFile(root)), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true }));
    const sources = createElanousSources({ root, configDir: root, ledger: null, runner: { submit: () => job, get: () => job, store: { list: () => [job], onNews: () => () => {} } } } as unknown as Parameters<typeof createElanousSources>[0]);
    const top = async () => whatItSees(await sources.work(), [], { may: ['see'], titles: true, answers: true })[0]!;
    run([draft]); expect(await top()).toMatchObject({ s: 'run', name: '한마디' });
    run([draft, no]); expect((await top()).name).toBe('한마디');
    run([draft, yes]); expect(await top()).toMatchObject({ s: 'run', name: '빵집에 걸 한 줄' });
    job.status = job.seats[0]!.status = 'done'; run([draft, yes, end]);
    expect(await top()).toMatchObject({ s: 'done', name: '빵집에 걸 한 줄', result: { text: '문을 열면 빵 냄새' } }); expect(JSON.stringify(await top())).not.toContain('빵집이에요');
    run([draft, yes, draft, end]); expect(JSON.stringify(await top())).not.toContain('빵');
    expect(sources.invite?.()).toContain('방명록'); rmSync(canDoFile(root)); expect(sources.invite?.()).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a thank-you or a goodbye is answered in kind; one with a wish in it is not taken for it', () => {
  for (const kind of ['고마워요', '정말 감사합니다!', '잘 놀다 갑니다. 고맙습니다.', '오늘 너무 즐거웠어요', 'Thank you so much!', 'Thanks, good night']) expect([kind, notYet(kind, readCanDo('/nowhere'))]).toEqual([kind, COME_AGAIN]);
  for (const wish of ['고마워요 를 영어로 옮겨 줘', '감사합니다 라고 적어 줘', 'Thank you card for my mother', '고마워요. 커피 한 잔 주세요', '안녕하세요']) expect([wish, onlyKind(wish)]).toEqual([wish, false]);
});
