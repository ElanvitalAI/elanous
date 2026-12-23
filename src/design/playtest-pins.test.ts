import { expect, test } from 'bun:test';
import { validateDesignBoard, type DesignBoard } from './design-model.js';
import { mergePins, pinsFor } from './playtest-pins.js';

const board: DesignBoard = {
  schema: 1, id: 'b', projectId: 'p', title: 'Board', activeDevice: 'mobile', themeTokens: {}, components: {}, updatedAt: 'now',
  steps: [{ id: 's1', title: 'Start', kind: 'screen', frameId: 'f1', nextStepIds: ['s2'] }, { id: 's2', title: 'Next', kind: 'screen', frameId: 'f2', nextStepIds: [] }],
  frames: [{ id: 'f1', title: 'First', stepId: 's1', device: 'mobile', width: 390, height: 844, layers: [{ id: 'cta', name: 'Go', kind: 'button', tokenRefs: {}, dataEl: 'go' }] }, { id: 'f2', title: 'Next', stepId: 's2', device: 'mobile', width: 390, height: 844, layers: [] }],
};
const box = { dataEl: 'go', tag: 'button', w: 60, h: 48, textW: 20, textH: 18 };

test('dead button is pinned to the observed layer and fixed run clears it', () => {
  const pins = pinsFor(board, 'f1', [box], [{ stepId: 's1', to: 'f1' }], 'time');
  expect(pins).toEqual([{ frameId: 'f1', layerId: 'cta', rule: 'dead-button', step: 's1', say: 'Button did not open the next screen.', at: 'time' }]);
  expect(mergePins(pins, pinsFor(board, 'f1', [box], [{ stepId: 's1', to: 'f2' }], 'later'), 'f1')).toEqual([]);
});

test('pins survive board validation', () => {
  const pin = { frameId: 'f1', layerId: 'cta', rule: 'dead-button' as const, step: 's1', say: 'Button did not open the next screen.', at: 'time' };
  const result = validateDesignBoard({ ...board, frames: [{ ...board.frames[0]!, playtestPins: [pin] }, board.frames[1]!] });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.board.frames[0]!.playtestPins).toEqual([pin]);
});

test('missing data-el uses frame and measured problems are separate', () => {
  expect(pinsFor(board, 'f1', [{ ...box, dataEl: null, w: 30, textW: 40 }], [], 'time')).toEqual([
    { frameId: 'f1', layerId: null, rule: 'small-target', step: 's1', say: 'Target is smaller than 44 pixels.', at: 'time' },
    { frameId: 'f1', layerId: null, rule: 'cut-text', step: 's1', say: 'Text is cut off.', at: 'time' },
  ]);
});
