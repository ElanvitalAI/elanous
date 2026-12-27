import { expect, test } from 'bun:test';
import { readBaseline, ROOT, scanRepo } from './policy-unread-numbers.js';
import { openPart } from '../../src/graph-runner/open-part-list.js';

test('absorb unit parts are open and their dynamic numeric policy entries are frozen', () => {
  expect(openPart('absorb-decide')).toBe(true);
  expect(openPart('absorb-make')).toBe(true);
  expect(readBaseline()['graphs/policies/weave-owner-save.yaml']).toEqual([
    'parts.absorb-decide',
    'parts.absorb-make',
    'parts.verb-decide',
    'parts.verb-make',
    'parts.verb-remember',
  ]);
  expect(scanRepo(ROOT)['graphs/policies/weave-owner-save.yaml']).toEqual([
    'parts.absorb-decide',
    'parts.absorb-make',
    'parts.verb-decide',
    'parts.verb-make',
    'parts.verb-remember',
  ]);
});
