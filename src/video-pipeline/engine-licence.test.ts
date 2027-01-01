import { expect, test } from 'bun:test';
import { CAPABILITIES } from './capabilities.js';
import { engineLicenseRefusal } from './engine-policy.js';

const offered = CAPABILITIES.flatMap(capability => capability.impls.map(impl => impl.id));

test('an engine whose licence is refused is offered for no work', () => {
  for (const id of ['ltx2-mlx', 'yue2-audiocpp', 'qwen-image-mlx', 'minimax-music3-mlx']) {
    expect(offered).not.toContain(id);
    expect(engineLicenseRefusal(id)).toMatch(/licence|non-commercial/i);
  }
});

test('nothing offered has a refused licence, and music, pictures and films keep a road', () => {
  expect(offered.filter(id => engineLicenseRefusal(id))).toEqual([]);
  expect(offered).toContain('acestep-cpp');
  for (const id of ['image-gen', 'video-gen', 'music-gen']) expect(CAPABILITIES.find(one => one.id === id)!.impls).not.toEqual([]);
});
