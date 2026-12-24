import { describe, expect, test } from 'bun:test';
import type { DesignBoard } from './design-model';
import { layerPaint } from './layer-style-edit';
import { applyProposedEdits, parseProposal, proposeEdit } from './propose-edit';

const board = {
  themeTokens: { ink: '#777777', surface: '#888888' },
  frames: [
    { id: 'one', layers: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: { fill: 'surface', foreground: 'ink' }, style: { radius: 4 } }] },
    { id: 'two', layers: [{ id: 'other', name: 'Other', kind: 'button', tokenRefs: {} }] },
  ],
} as unknown as DesignBoard;

describe('design edit proposals', () => {
  test('returns a hand-written before and after', () => {
    expect(parseProposal('{"edits":[{"layerId":"button","property":"radius","value":16}]}', board, 'one')).toEqual({ ok: true, edits: [{ layerId: 'button', property: 'radius', before: 4, after: 16 }] });
  });
  test('rejects a whole mixed proposal with an out-of-frame layer', () => {
    expect(parseProposal('{"edits":[{"layerId":"button","property":"radius","value":16},{"layerId":"other","property":"radius","value":8}]}', board, 'one')).toEqual({ ok: false, why: 'Layer is not in this frame' });
  });
  test('rejects malformed, unknown and invalid style values', () => {
    expect(parseProposal('?', board, 'one').ok).toBe(false);
    expect(parseProposal('{"edits":[{"layerId":"button","property":"borderRadius","value":16}]}', board, 'one').ok).toBe(false);
    expect(parseProposal('{"edits":[{"layerId":"button","property":"radius","value":-1}]}', board, 'one').ok).toBe(false);
  });
  test('the text colour is its own property, a colour name is understood, and only that layer changes', () => {
    for (const value of ['blue', 'Blue', '파랑', '#2563EB']) {
      const got = parseProposal(`\`\`\`json\n{"edits":[{"layerId":"button","property":"color","value":"${value}"}]}\n\`\`\``, board, 'one');
      expect(got).toEqual({ ok: true, edits: [{ layerId: 'button', property: 'color', before: null, after: '#2563EB' }] });
      if (!got.ok) throw new Error(got.why);
      const next = applyProposedEdits(board, 'one', got.edits, '2026-12-24T00:00:00.000Z');
      if (!next.ok) throw new Error(next.why);
      const layer = next.board.frames[0]!.layers[0]!;
      expect(layer.style).toEqual({ radius: 4, color: '#2563EB' });
      expect([layerPaint(next.board, layer).color, layerPaint(next.board, layer).fill]).toEqual(['#2563EB', '#888888']);
      expect(next.board.frames[1]).toEqual(board.frames[1]!);
    }
    expect(parseProposal('{"edits":[{"layerId":"button","property":"color","value":"bluish"}]}', board, 'one').ok).toBe(false);
  });
  test('warns for insufficient contrast', async () => {
    const result = await proposeEdit({ board, frameId: 'one', say: 'Round the button' }, async () => '{"edits":[{"layerId":"button","property":"radius","value":16}]}');
    expect(result.ok).toBe(true);
    if (result.ok) { expect(result.contrast.passes).toBe(false); expect(result.contrast.line).toContain('Warning: contrast'); }
  });
  test('does not claim unknown contrast or a failed brain call is OK', async () => {
    const missing = { ...board, themeTokens: {} };
    const result = await proposeEdit({ board: missing, frameId: 'one', say: 'Round it' }, async () => '{"edits":[{"layerId":"button","property":"radius","value":16}]}');
    if (!result.ok) throw new Error(result.why);
    expect(result.contrast).toEqual({ ratio: null, passes: false, line: 'Contrast unavailable: colors could not be resolved' });
    expect(await proposeEdit({ board, frameId: 'one', say: 'Round it' }, async () => { throw new Error('timeout'); })).toEqual({ ok: false, why: 'Could not get a proposal' });
  });
});
