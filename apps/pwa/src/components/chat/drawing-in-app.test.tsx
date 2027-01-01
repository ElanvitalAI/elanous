import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseFillRequest } from '@/lib/chat-screen-gate';
import type { AppDrawing } from '../../../../../src/rtcu/draw-in-app/plan';
import { OutputCardView } from './blocks/OutputCardView';
import { ScreenStartCard } from './ScreenStartCard';

const drawing: AppDrawing = { say: '로그인 흐름을 그려요.', width: 1280, height: 720, things: [{ kind: 'box', x: 60, y: 200, width: 200, height: 90, label: '이메일' }, { kind: 'arrow', from: { x: 260, y: 245 }, to: { x: 400, y: 245 } }, { kind: 'text', x: 330, y: 220, text: '맞으면' }] };
const none = () => undefined;

test('a wish for a drawing in Keynote goes to the screen door; a question or a refusal does not', () => {
  expect(parseFillRequest('키노트에 로그인 흐름을 그려 줘')?.app).toBe('Keynote');
  expect(parseFillRequest('draw our login flow in Keynote')?.app).toBe('Keynote');
  for (const say of ['키노트가 뭐야?', '키노트에 그리지 마', '로그인 흐름을 그려 줘']) expect(parseFillRequest(say)).toBeNull();
});

test('the start card shows the drawing itself, and says nothing about saving with a key or a window', () => {
  const html = renderToStaticMarkup(<ScreenStartCard prompt={{ app: 'Keynote', text: null, save: false, drawing }} running={false} onApprove={none} onDecline={none} onStop={none} />);
  for (const part of ['data-el="draw.app.plan"', '이메일', '맞으면', '<line', 'data-elanous-action="screen-approve"']) expect(html).toContain(part);
  for (const part of ['Ctrl+S', drawing.say]) expect(html).not.toContain(part); // before the yes nothing says «drawn»
});

test('the finished card is the picture with Attach, without the inner steps', () => {
  const html = renderToStaticMarkup(<OutputCardView card={{ kind: 'rtcu.output-card@1', status: 'done', title: 'Draw in Keynote', app: 'Keynote', result: drawing.say, ref: { graph: 'g', run: 'r', node: 'n' }, buttons: [], irreversible: [],
    picture: { src: 'data:image/png;base64,AAAA', note: 'It stands in a new Keynote file that is not saved yet. Colors are left out.' }, evidence: { mode: 'supervised-hand', steps: 3, frameHashes: [], stopReason: 'done', startedAt: null, endedAt: null },
    replay: { label: 'View process', href: '' }, focus: { before: 'unknown', after: 'Keynote', changed: true } } as never} />);
  for (const part of ['data-el="draw.app.picture"', 'data-el="draw.app.attach"', drawing.say]) expect(html).toContain(part);
  expect(html).not.toContain('supervised-hand');
});
