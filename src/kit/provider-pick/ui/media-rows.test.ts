import { expect, test } from 'bun:test';
import { gen3dRows } from './gen3d.js';
import { imageRows } from './image.js';
import { videoRows } from './video.js';

test('media rows expose only suffixes and hide the RunPod key action by policy', () => {
  const rows = gen3dRows({ meshy: '••••3f9a' }, true, false);
  expect(rows).toEqual([
    { provider: 'meshy', status: 'stored', mask: '••••3f9a', editable: true },
    { provider: 'runpod', status: 'seat', mask: undefined, editable: false },
  ]);
  expect(gen3dRows({}, false, true)[1]?.editable).toBe(true);
  expect(imageRows({})[0]?.status).toBe('disconnected');
  expect(videoRows({}, true)[0]?.status).toBe('connected');
  expect(videoRows({}, false)[1]?.status).toBe('soon');
});
