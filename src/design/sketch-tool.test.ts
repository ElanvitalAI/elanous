import { expect, test } from 'bun:test';
import { sketchFromOutput } from './sketch-card.js';
import { SKETCH_TOOL, withSketch } from './sketch-tool.js';
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';

const turn = (line: string | undefined) => {
  const surface = withSketch({ kind: 'x', specs: [], dispatch: async () => 'inner' } as unknown as DaemonToolSurface, line);
  return (args: Record<string, unknown>, name = SKETCH_TOOL) => surface.dispatch(name, args, { signal: new AbortController().signal } as never) as Promise<{ ok?: boolean; code?: string }>;
};

test('the person asked: the wish goes to the sheet with what the talk was about, once in an answer', async () => {
  const call = turn('방금 말한 이 구조를  그려 줘'), first = await call({ asked: '이 구조를 그려', about: '로드밸런서 뒤에 서버 둘' });
  expect(sketchFromOutput('mcp__daemon__draw_sketch', [{ type: 'text', text: JSON.stringify(first) }])).toEqual({ wish: '방금 말한 이 구조를  그려 줘\n\nWhat this is about, from the talk:\n로드밸런서 뒤에 서버 둘' });
  expect((await call({ asked: '그려' })).code).toBe('once');
  expect(await call({}, 'Read')).toBe('inner' as never);
});
test('never unasked: words nobody wrote, no words, and a turn without a person', async () => {
  expect([await turn('서버 구성이 어떻게 돼?')({ asked: '그려 줘' }), await turn('그려 줘')({}), await turn(undefined)({ asked: '그려' })].map((one) => one.code)).toEqual(['not-asked', 'not-asked', 'not-asked']);
  expect(sketchFromOutput(SKETCH_TOOL, await turn(undefined)({ asked: 'a' }))).toBeNull(); expect(sketchFromOutput('Read', { sketch: { wish: 'x' } })).toBeNull();
});
