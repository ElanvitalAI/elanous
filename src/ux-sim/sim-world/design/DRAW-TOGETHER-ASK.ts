// «이 구조를 그려 줘» on a drawing that has no file: the real door, what the brain is told, and what never gets through. Only the brain is played.
import { handleDrawAsk, type DrawBrain } from '../../../design/docs/draw-ask.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BOX = { id: 'lb', type: 'rectangle', x: 0, y: 0, width: 160, height: 80, version: 1, isDeleted: false, boundElements: null };
const STEPS = { say: '서버를 그렸습니다.', ops: [{ op: 'add-box', id: 's1', label: '서버', beside: 'lb', side: 'right' }, { op: 'add-arrow', id: 'a1', from: 'lb', to: 's1' }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DRAW-TOGETHER-ASK',
  title: 'A sentence draws into the open drawing of the chat: steps come back, nothing is kept',
  async run(ctx) {
    const failures: string[] = [], told: Parameters<DrawBrain>[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('draw.together', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    let says: () => string = () => JSON.stringify(STEPS);
    const ask = async (body: unknown, init: RequestInit = {}) => {
      const response = await handleDrawAsk(new Request('http://pc/v1/draw/ask', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...init }), async (...args) => { told.push(args); return says(); });
      return [response.status, await response.json() as Record<string, unknown>] as const;
    };
    const user = () => { const said = told.at(-1)![1]; return typeof said === 'string' ? said : said.map((one) => (one.type === 'text' ? one.text : `<${one.type}>`)).join('\n'); };

    check('steps come back as they were said', await ask({ elements: [BOX], text: '서버를 그려 줘' }), [200, { ok: true, ...STEPS }]);
    says = () => JSON.stringify({ say: '그렸습니다.', ops: [{ op: 'add-box', id: 'one', label: '하나' }] });
    check('an empty sheet is a drawing too', (await ask({ elements: [], text: '구조를 그려 줘' }))[0], 200);
    says = () => JSON.stringify(STEPS);
    await ask({ elements: [BOX], text: '여기 화살표', chosen: ['lb', 'ghost'], view: { x: 0, y: 0, width: 800, height: 600 } });
    check('«here» is what the person chose, and only what is there', [user().includes('has chosen: "lb".'), user().includes('ghost'), user().includes('0,0 800x600')], [true, false, true]);
    await ask({ elements: [BOX], text: '여기 화살표', last: 'lb', picture: { mediaType: 'image/jpeg', base64: 'AAAA', at: { x: 0, y: 0, width: 400, height: 300 } } });
    check('without a choice it is what was drawn last, and the picture goes along', [user().includes('drew last: "lb"'), user().includes('<image>'), user().includes('0,0 400x300')], [true, true, true]);

    const asked = told.length;
    for (const [name, body] of [['no words', { elements: [BOX], text: ' ' }], ['no drawing', { text: '그려 줘' }], ['things without a name', { elements: [{ type: 'rectangle' }], text: '그려 줘' }], ['no JSON', '{'], ['a wish without end', { elements: [], text: '가'.repeat(4001) }]] as const) check(`${name} is refused`, await ask(body), [400, { ok: false, reason: 'bad-request' }]);
    check('and the brain is not asked for them', told.length, asked);
    check('a look is no wish', (await handleDrawAsk(new Request('http://pc/v1/draw/ask'))).status, 405);
    says = () => '그릴 수 없습니다';
    check('no steps: said plainly, asked twice at most', [await ask({ elements: [BOX], text: '그려 줘' }), told.length - asked], [[422, { ok: false, reason: 'not-drawn' }], 2]);
    says = () => { throw new Error('offline'); };
    check('no AI: the page learns only that', await ask({ elements: [BOX], text: '그려 줘' }), [502, { ok: false, reason: 'no-brain' }]);
    const stop = new AbortController(); stop.abort();
    check('stopped before it began: the brain is not asked', [(await ask({ elements: [BOX], text: '그려 줘' }, { signal: stop.signal }).catch(() => [499]))[0], told.length], [499, asked + 3]);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
