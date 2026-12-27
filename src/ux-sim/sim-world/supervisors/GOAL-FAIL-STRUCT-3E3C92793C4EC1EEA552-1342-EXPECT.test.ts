import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectedSceneKeys, packScenesWithoutExpect } from '../pack-expect-check.js';

const worlds = resolve(import.meta.dir, '../../worlds');
const key = 'supervisors/GOAL-FAIL-STRUCT-3E3C92793C4EC1EEA552-1342-PROOF';
const pack = resolve(worlds, `packs/${key}.yaml`);

test('the host transport scene ships a green expectation and is rejected when it is absent', () => {
  const entry = JSON.parse(readFileSync(resolve(worlds, `expect/${key}.json`), 'utf8'));
  expect(entry.entries[key].expect).toBe('green');
  const keys = expectedSceneKeys(resolve(worlds, 'expect'));
  expect(packScenesWithoutExpect([pack], keys)).toEqual([]);
  keys.delete(key);
  expect(packScenesWithoutExpect([pack], keys)).toHaveLength(1);
});
