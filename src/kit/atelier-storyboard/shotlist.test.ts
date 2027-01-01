import { expect, test } from 'bun:test';
import { billedShotLengths, engineSeconds, splitDurations, policy } from './shotlist.js';

import {
  canRegenerate,
  clipName,
  dialectPrompt,
  editAction,
  estimate,
  moveShot,
  parseShotlist,
  serializeShotlist,
  shots,
  toEdl,
  totals,
  type Shotlist,
} from './shotlist.js';

test('largest remainders preserve the brief, engine rounds up', () => {
  for (const duration of [6, 15, 30]) {
    const parts = splitDurations(duration, [1, 2, 1, 2, 1, 2]);
    expect(parts.reduce((a, b) => a + b)).toBe(duration);
    expect(parts.every((n) => n > 0 && Number.isInteger(n / policy.step))).toBe(true);
  }
  expect(engineSeconds(2.5)).toBe(4);
});

function fixture(): Shotlist {
  return {
    shotlist: 1,
    brief: { goal: 'launch', locale: 'en', seconds: 15, aspect: '9:16', photo: 'product.png', brand: null },
    elements: [{ id: 'prod', kind: 'product', refs: ['product.png'] }],
    scenes: Array.from({ length: 3 }, (_, i) => ({
      id: 's' + i,
      shots: [0, 1].map((j) => ({
        id: 'x' + i + j,
        dur_s: 2.5,
        camera: { move: 'pan', lens: '35mm', framing: 'wide' },
        action: 'turn',
        refs: ['prod'],
        prompt: 'rotate',
        pick: { provider: 'higgsfield', source: 'own-key', capability: 'video.shot', model: null, est_usd: 0.16 },
        takes: [],
      })),
    })),
  };
}
test('billed lengths exclude free and captured shots and disappear when no rounding is needed', () => {
  const list = shots(fixture());
  expect(Object.values(billedShotLengths(list)!)).toEqual([6, 4, 24]); // source: graphs/policies/higgsfield.yaml
  list[0].pick.source = 'free';
  list[1].capture = { reasons: [] };
  expect(Object.values(billedShotLengths(list)!)).toEqual([4, 4, 16]); // source: graphs/policies/higgsfield.yaml
  for (const shot of list) shot.dur_s = 4;
  expect(billedShotLengths(list)).toBeUndefined();
  expect(billedShotLengths([])).toBeUndefined();
});
test('YAML round trip and named validation errors', () => {
  const board = fixture();
  expect(parseShotlist(serializeShotlist(board))).toEqual({ ok: true, value: board });
  expect(parseShotlist({ ...board, scenes: [] })).toEqual({ ok: false, errors: ['scenes'] });
  const shot = shots(board)[0];
  shot.dur_s = -1;
  shot.camera.move = 'unknown';
  shot.pick.provider = 'unknown';
  const result = parseShotlist(board);
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.errors).toEqual(expect.arrayContaining(['x00.dur_s', 'x00.camera.move', 'x00.pick.provider']));
});
test('cross-scene move changes clip order and contiguous record timecodes', () => {
  const board = fixture();
  moveShot(board, 'x10', 's0', 'x00');
  expect(shots(board)[0].id).toBe('x10');
  expect(board.scenes.map((x) => x.shots.length)).toEqual([3, 1, 2]);
  const edl = toEdl(board);
  const events = edl.split('\r\n').filter((x) => /^\d{3}/.test(x));
  expect(events).toHaveLength(6);
  expect(events[0]).toEndWith('00:00:00:00 00:00:02:12 00:00:00:00 00:00:02:12');
  expect(events.at(-1)).toEndWith('00:00:15:00');
  expect(edl).toContain('FROM CLIP NAME: 01-x10.mp4');
  expect(clipName(shots(board)[5], 5)).toBe('06-x21.mp4');
});
test('estimate, unknown count, prompt correction and retry budget', () => {
  const list = shots(fixture());
  expect(engineSeconds(31)).toBe(15);
  expect(estimate('own-key', 2.5, 0.04)).toBe(0.16);
  expect(estimate('subscription', 2.5)).toBe(0);
  list[0].pick.est_usd = estimate('own-key', 2.5);
  expect(totals(list)).toEqual({ usd: 0.8, unknown: 1 });
  const shot = list[0];
  expect(dialectPrompt(shot, null)).toContain('rotate');
  editAction(shot, 'slide');
  expect(shot.prompt).toBeUndefined();
  const prompt = dialectPrompt(
    shot,
    { primary: '#113355', secondary: '#224466', highlight: '#ffffff', titleFont: '', bodyFont: '' },
    '로고 흐림',
  );
  for (const text of ['slide', '로고 흐림', '#113355']) expect(prompt).toContain(text);
  for (let i = 0; i < 3; i++) {
    shot.takes.push({
      id: 't' + i,
      provider: 'higgsfield',
      source: 'own-key',
      seconds: 4,
      cost_usd: null,
      file: 'clip.mp4',
      verdict: null,
      note: '',
    });
    expect(canRegenerate(shot)).toBe(i < 2);
  }
});
