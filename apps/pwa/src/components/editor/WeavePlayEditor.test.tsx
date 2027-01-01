import { describe, expect, test } from 'bun:test';
import { fakePlayDoor } from './weave-play-fake';
import { mountEditor } from './weave-play-editor-harness';
import { act } from 'react-test-renderer';
import { ReactFlow } from '@xyflow/react';
import { GraphCanvasEditor } from './GraphCanvasEditor';
import { text } from './weave-play-test-harness';

describe('WEAVE-PLAY-CANVAS in the real editor', () => {
  test('clicking a red canvas node opens its first recorded error', async () => {
    const door = fakePlayDoor(1);
    const original = door.client.playWeave;
    door.client.playWeave = async (id, body) => {
      const response = await original(id, body);
      if (!response.ok) return response;
      return { ...response, play: { ...response.play, status: 'failed', steps: [
        { seq: 1, ts: '2026-01-01', type: 'node-exit', node: 'draft', outcome: 'failed', reason: 'compiler: missing module' },
        { seq: 2, ts: '2026-01-01', type: 'node-exit', node: 'draft', outcome: 'error', reason: 'later retry' },
      ] } };
    };
    const ed = await mountEditor(door);
    try {
      await ed.click(ed.el('weave.play.run'));
      expect(ed.badges().draft).toBe('failed');
      expect(ed.all('weave.play.failure.reason')).toHaveLength(0);
      const flow = ed.root.findByType(GraphCanvasEditor).findByType(ReactFlow);
      await act(async () => flow.props.onNodeClick({}, { id: 'draft', type: 'canvas' }));
      expect(text(ed.el('weave.play.failure.reason'))).toBe('compiler: missing module');
    } finally { await ed.unmount(); }
  });

  test('/editor page → 실행 그래프 목록 → 캔버스에서 편집 → ▶ 플레이 → the node cards show done', async () => {
    const door = fakePlayDoor(1);
    const ed = await mountEditor(door);
    try {
      expect(ed.el('weave.play.set').findAllByType('option').map((o) => o.props.value)).toEqual(['기본', '거절']);
      expect(ed.root.findAll((n) => typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('canvas-node-') && typeof n.type === 'string')).toHaveLength(5);
      expect(ed.badges()).toEqual({});
      await ed.click(ed.el('weave.play.run'));
      expect(door.requests).toHaveLength(1);
      expect(door.requests[0]).toMatchObject({ universe: 'sim', set: '기본' });
      expect(String(door.requests[0]!.yaml)).toContain('graph_id: weave-play-demo');
      expect(ed.badges()).toEqual({ intake: 'done', draft: 'done', review: 'done', publish: 'done' });
    } finally { await ed.unmount(); }
  });

  test('the editor Play path does not require the optional run-feed door', async () => {
    const ed = await mountEditor(fakePlayDoor(4));
    try {
      await ed.click(ed.el('weave.play.run'));
      expect(ed.badges()).toEqual({ intake: 'done', draft: 'done', review: 'done', publish: 'done' });
    } finally { await ed.unmount(); }
  });
});
