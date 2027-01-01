import { describe, expect, test } from 'bun:test';
import type { DaemonClient } from './daemon-client';
import { fillLink, fillText, findQuick, NotReached, readQuick, runQuick, sumOf, whenOf, wordFrom, type QuickLink } from './quick-client';
import { buildWhatRows, readComputerFacts, readPhoneFacts } from './what-this-phone-can-do';

const answers = (table: Record<string, unknown>): DaemonClient => ({ fetchResponse: async (path: string) => { const one = table[path]; if (one === undefined) return Response.json({}, { status: 404 }); if (one instanceof Error) throw one; return typeof one === 'number' ? Response.json({}, { status: one }) : Response.json(one, { status: (one as { error?: string }).error ? 409 : 200 }); } }) as never;
const ACTIONS = { actions: [{ id: 'ask', title: { ko: '물어보기', en: 'Ask' }, kind: 'ask' }, { id: 'status', title: { ko: '상태', en: 'Status' }, kind: 'look' }] };
const LINKS = { links: [{ keyword: 'map', title: '지도', url: 'https://map.example.test/?q={곳}' }, { keyword: 'bad', title: 'x', url: 'javascript:alert(1)' }] };

describe('QUICK-PAGE-ON-THE-PHONE', () => {
  test('a part that is not there is left out, one that fails is named, and only silence from all is «not reached»', async () => {
    const read = await readQuick(answers({ '/v1/actions': ACTIONS, '/v1/quick/links': LINKS, '/v1/quick/copied': 503 }), true);
    expect([read.here, read.failed, read.collects]).toEqual([['actions', 'links'], ['copied'], null]);
    expect(read.things.map((one) => one.title)).toEqual(['물어보기', '상태', '지도']);
    const off = new Error('off');
    expect(readQuick(answers({ '/v1/actions': off, '/v1/quick/texts': off, '/v1/quick/links': off, '/v1/quick/copied': off }), true)).rejects.toBeInstanceOf(NotReached);
  });
  test('a name is found in both languages, before what is only inside a text, and the last used first', async () => {
    const { things } = await readQuick(answers({ '/v1/actions': ACTIONS, '/v1/quick/links': LINKS, '/v1/quick/texts': { texts: [{ word: 'a', name: '메모', text: '지도는 여기' }] } }), true);
    expect(findQuick(things, 'ask', {}).map((one) => one.id)).toEqual(['actions:ask']);
    expect(findQuick(things, '지도', { 'texts:a': 9 }).map((one) => one.id)).toEqual(['links:map', 'texts:a']);
    expect(findQuick(things, '', { 'actions:status': 5, 'links:map': 9 }).map((one) => one.id).slice(0, 2)).toEqual(['links:map', 'actions:status']);
  });
  test('a word put into an address cannot leave its place', () => {
    const link: QuickLink = { part: 'links', id: 'links:map', title: '지도', keyword: 'map', url: 'https://map.example.test/?q={곳}', blanks: ['곳'] };
    expect(fillLink(link, { 곳: '서울역&x=1#y' })).toBe('https://map.example.test/?q=%EC%84%9C%EC%9A%B8%EC%97%AD%26x%3D1%23y');
  });
  test('a text is filled once: what was typed or copied is not read again', () => {
    expect(fillText('{{ask:이름}} {{time}} {{clipboard}}{{cursor}} {{else}}', { 이름: '{{time}}' }, '$1{{date}}', new Date(2026, 0, 2, 3, 4))).toBe('{{time}} 03:04 $1{{date}} {{else}}');
  });
  test('an action that needs a yes brings its question; a screen loses the name of the app', async () => {
    const ask = { graphId: 'action-run', runId: 'r', nodeId: 'ask', since: 's', irreversible: true };
    expect(await runQuick(answers({ '/v1/actions/run': { error: 'needs-yes', said: 'x', ask } }), 'actions:letter', '')).toEqual({ said: 'x', ask });
    expect(await runQuick(answers({ '/v1/actions/run': { ok: true, said: 'x', open: '/app/chat/?session=1' } }), 'actions:ask', 'hi')).toEqual({ said: 'x', open: '/chat/?session=1' });
  });
  test('an empty action answer is a failure, not success', async () => {
    expect(await runQuick(answers({ '/v1/actions/run': { ok: true, said: '', text: 'Bonjour' } }), 'actions:translate', 'Hello')).toEqual({ said: '', text: 'Bonjour' });
    await expect(runQuick(answers({ '/v1/actions/run': { ok: true, said: '  ' } }), 'actions:ask', 'A sentence')).rejects.toMatchObject({ code: 'empty-answer' });
  });
  test('a sum is a sum and words are not; a word is made from the name and is never one that is taken', () => {
    expect(sumOf('3*4')).toBe('12'); expect(sumOf('주소')).toBeNull();
    expect([wordFrom('우리 집: 주소!', []), wordFrom('Home', ['home', 'home-2']), wordFrom('!!', [])]).toEqual(['우리-집-주소', 'Home-3', 'text']);
  });
});

test('the row of the next meeting counts down, says that it began, and goes when it ends', () => {
  const next = { startMs: 100 * 60_000, endMs: 130 * 60_000 }, said = (minute: number) => { const at = whenOf(next, minute * 60_000); return at && [at.words, at.values.hours, at.values.minutes, at.soon]; };
  expect(said(0)).toEqual(['in {hours} h {minutes} min', 1, 40, false]); expect(said(40)).toEqual(['in {hours} h', 1, 0, true]);
  expect(said(65)).toEqual(['in {minutes} min', 0, 35, true]); expect(said(99.5)?.slice(0, 3)).toEqual(['in {minutes} min', 0, 1]);
  expect(said(100)?.[0]).toBe('It has started'); expect(said(129.9)?.[0]).toBe('It has started'); expect(said(130)).toBeNull();
});

describe('WHAT-THIS-PHONE-CAN-DO', () => {
  test('phone facts reflect browser vs Elanous app with finger check vs computer', () => {
    const browserPhone = readPhoneFacts({
      onPhone: true,
      inApp: false,
      canSignFinger: false,
      hasShareApi: false,
      hasClipboardWrite: true,
      hasClipboardRead: false,
      notice: 'default',
    });
    expect([browserPhone.canApproveIrreversible, browserPhone.canShare, browserPhone.canCopy, browserPhone.canPaste]).toEqual([false, false, true, false]);

    const appPhone = readPhoneFacts({
      onPhone: true,
      inApp: true,
      canSignFinger: true,
      hasShareApi: false,
      hasClipboardWrite: true,
      hasClipboardRead: true,
      notice: 'granted',
    });
    expect([appPhone.canApproveIrreversible, appPhone.canShare, appPhone.canCopy, appPhone.canPaste, appPhone.notice]).toEqual([true, true, true, true, 'granted']);

    const desktop = readPhoneFacts({
      onPhone: false,
      inApp: false,
      canSignFinger: false,
      hasShareApi: false,
      hasClipboardWrite: true,
      hasClipboardRead: true,
      notice: 'denied',
    });
    expect(desktop.canApproveIrreversible).toBe(true);
  });

  test('computer facts report live capabilities when reached and only connection failure when unreachable', async () => {
    const computer = await readComputerFacts(answers({
      '/v1/actions': { actions: [...ACTIONS.actions, { id: 'sc', title: { ko: '백업', en: 'Backup' }, kind: 'script' }] },
      '/v1/quick/texts': { texts: [{ word: 'addr', name: '주소', text: '서울' }] },
      '/v1/quick/links': LINKS,
      '/v1/quick/copied': { enabled: true, entries: [{ id: 'c1', text: 'hello', when: 1 }] },
    }), true);
    expect(computer.reached).toBe(true);
    expect(computer.scripts).toBe(1);
    expect(computer.parts).toEqual({
      actions: { state: 'ready', count: 3 },
      texts: { state: 'ready', count: 1 },
      links: { state: 'ready', count: 1 },
      copied: { state: 'ready', count: 1 },
    });

    const phone = readPhoneFacts({ onPhone: true, inApp: true, canSignFinger: true, hasShareApi: true, hasClipboardWrite: true, hasClipboardRead: true, notice: 'granted' });
    const rows = buildWhatRows(phone, computer);
    expect(rows.find((row) => row.id === 'computer.copied')?.can).toBe(true);

    const notYetComputer = await readComputerFacts(answers({
      '/v1/actions': ACTIONS,
      '/v1/quick/copied': { enabled: false, cannotUse: 'not-on-this-computer-yet', entries: [] },
    }), true);
    const notYetRows = buildWhatRows(phone, notYetComputer);
    expect(notYetRows.find((row) => row.id === 'computer.copied')?.can).toBe(false);
    expect(notYetRows.find((row) => row.id === 'computer.copied')?.detail).toContain('does not work on this computer yet');

    const off = new Error('off');
    const away = await readComputerFacts(answers({ '/v1/actions': off, '/v1/quick/texts': off, '/v1/quick/links': off, '/v1/quick/copied': off }), true);
    expect(away.reached).toBe(false);
    const awayRows = buildWhatRows(phone, away).filter((row) => row.group === 'computer');
    expect(awayRows).toEqual([
      { id: 'computer.connection', group: 'computer', can: false, title: 'Connection to this computer', detail: 'The computer cannot be reached.' },
    ]);
  });
});
