import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addItem, setItem } from '../release-loop/checklist.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { countSharedGuardReach, guardPattern } from './shared-guard-reach.js';

const before = readFileSync(join(import.meta.dir, 'wrap-author.ts'), 'utf8');
const after = before.replace('delet(?:e|es|ion)', 'delet(?:e|es|ion|ing)');

test('reach is the union of newly guarded open cells and reports actual matching words', () => {
  const root = mkdtempSync(join(tmpdir(), 'guard-reach-'));
  setElanousConfigDir(root);
  try {
    addItem('9.9.9', { id: 'A', title: 'deleting records', dispatchKind: 'ops' });
    addItem('9.9.9', { id: 'B', title: 'deleting data', doneCriterion: 'DELETING files', dispatchKind: 'ops' });
    addItem('9.9.9', { id: 'C', title: 'deleting a customer', dispatchKind: 'ops' });
    addItem('9.9.9', { id: 'D', title: 'deleting files', dispatchKind: 'ops' });
    setItem('9.9.9', 'D', { status: 'green' }, 'JUD-TEST');
    const args = { root, version: '9.9.9', before, after };
    expect(countSharedGuardReach(args)).toEqual({ version: '9.9.9', total: 2, words: { deleting: 2 } });
    expect(countSharedGuardReach(args)).toEqual({ version: '9.9.9', total: 2, words: { deleting: 2 } });
    expect(countSharedGuardReach({ ...args, after: before })).toEqual({ version: '9.9.9', total: 0, words: {} });
    expect(() => countSharedGuardReach({ ...args, version: '9.9.8' })).toThrow('not known');
    expect(() => guardPattern('export const guarded = () => true')).toThrow('unknown');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
