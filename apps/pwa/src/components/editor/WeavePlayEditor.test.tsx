import { describe, expect, test } from 'bun:test';
import { fakePlayDoor } from './weave-play-fake';
import { mountEditor } from './weave-play-editor-harness';

describe('WEAVE-PLAY-CANVAS in the real editor', () => {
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
});
