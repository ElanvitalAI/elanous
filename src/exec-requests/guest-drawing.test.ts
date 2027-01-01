import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { svgToShape } from '../design/canvas-ops.js';
import { drawingsFolder, drawingWish, DRAWING_WAITS, guestDrawingKeep, NOT_DRAWN, NOTHING_TO_DRAW, readDrawing } from './guest-drawing.js';
import { onTheWall } from './on-the-wall.js';

const ASK = '우주를 나는 고래 그려 줘';
const SHAPES = ['<rect x="0" y="0" width="160" height="90" fill="#24364B"/>', '<circle cx="80" cy="45" r="20" fill="#fff"/>', '<path d="M10 10L20 20" fill="none" stroke="#000000" stroke-width="2" onload="x()"/>', '<ellipse cx="9" cy="9" rx="3" ry="2" fill="#E7AD70"/>', '<polygon points="1,1 5,1 5,5" fill="#C77C67"/>', '<rect x="4" y="4" width="8" height="6" rx="2" fill="url(#gone)"/>'];
const whole = `yes\n우주를 나는 고래\n<svg viewBox="0 0 160 90">\n${SHAPES.join('\n')}\n</svg>`;

test('a wish for a picture is told from a wish for a drawing that must be right', () => {
  for (const yes of [ASK, '토끼랑 거북이 그려주세요!', '우리 강아지 그려 줘. 나는 민지야', '모자 쓰고 춤추고 있는 곰 그려 줘', '풍선을 들고 하늘을 나는 고래 그려 줘', 'Could you please draw a cat and a dog?', 'Please draw a whale in space', DRAWING_WAITS]) expect([yes, drawingWish(yes)]).toEqual([yes, true]);
  for (const no of ['매출 차트 그려 줘', '조직도 그려 줘', '새 로고 그려 줘', '그려 줘', '어제 그려 준 그림 보여 줘', '고래 노래 불러 줘', '보고서 작성하고 고래 그려 줘', '보고서 작성, 고래 그려 줘', '회의 요약한 다음에 고래 그려 줘', '커피 주문해 줘. 고래 그려 줘', '메일을 보내고 나서 고래 그려 줘', '만들고 고래 그려 줘', 'Write the report and draw a whale', 'Draw a whale and send it to my team']) expect([no, drawingWish(no)]).toEqual([no, false]);
});

test('only whole shapes, in the colours of the series, and nothing else of the answer', () => {
  const got = readDrawing(ASK, whole);
  expect(got).toMatchObject({ verdict: 'yes', subject: '우주를 나는 고래', shapes: 6 });
  expect(got.picture).not.toContain('onload'); expect(got.picture).not.toContain('#fff"'); expect(got.picture).not.toContain('url(');
  expect(got.picture).toContain('fill="#F7EED7"');
  expect(svgToShape(got.picture!).paths).toHaveLength(6); // Elanous Design takes the file as it is
  expect(readDrawing(ASK, whole.slice(0, whole.indexOf('<path') + 20)).shapes).toBe(2);
  expect(readDrawing(ASK, 'yes\n우주를 나는')).toMatchObject({ subject: '', picture: null });
  expect(readDrawing(ASK, whole.replace('우주를 나는 고래', '나쁜 말'))).toMatchObject({ subject: '', picture: null });
  expect(readDrawing(ASK, whole.replace('yes', 'no'))).toMatchObject({ verdict: 'no', subject: '', picture: null });
});

test('the wall is told what is drawn only after yes, and the picture grows', () => {
  const w = { text: ASK, status: 'running', summary: '', seats: [{ graphId: 'guest-drawing', runId: 'r1' }] }, now = { root: '/nowhere' };
  expect(onTheWall({ ...w, status: 'planning', seats: [] }, now)).toMatchObject({ text: DRAWING_WAITS, said: DRAWING_WAITS });
  expect(onTheWall(w, { ...now, written: 'ye' })?.text).toBe(DRAWING_WAITS);
  expect(onTheWall(w, { ...now, written: whole.replace('yes', 'no') })).toEqual({ graph: 'guest-drawing', text: DRAWING_WAITS, said: DRAWING_WAITS, step: '그리고 있어요', picture: '' });
  expect(onTheWall(w, { ...now, written: whole })?.picture?.match(/<path/gu)).toHaveLength(6);
  expect(onTheWall({ ...w, status: 'done', summary: NOT_DRAWN }, now)?.text).toBe(DRAWING_WAITS);
  expect(onTheWall({ ...w, text: '매출 차트 그려 줘', seats: [] }, now)).toBeNull();
});

test('the picture is kept as a file; a broken answer is no picture', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-drawing-'));
  try {
    const keep = (draw: string) => guestDrawingKeep({ graphId: 'guest-drawing', runId: 'r1', nodeId: 'keep', stateRoot: root, input: {}, graphInput: { ask: ASK }, outputs: { draw } });
    expect(await keep(whole)).toMatchObject({ ok: true, result: { summary: '우주를 나는 고래' } });
    expect(readFileSync(join(drawingsFolder(root), 'r1.svg'), 'utf8')).toStartWith('<svg xmlns=');
    expect(await keep('no\n고래')).toMatchObject({ ok: true, result: { summary: NOT_DRAWN } });
    expect(await keep('empty\n')).toMatchObject({ ok: true, result: { summary: NOTHING_TO_DRAW } });
    expect(await keep('yes\n우주를 나는 고래\n<svg>')).toMatchObject({ ok: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
