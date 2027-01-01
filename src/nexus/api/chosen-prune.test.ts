import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chosenActions, saveChosenActions } from '../../actions/chosen.js';
import { nexusRootDir, setTestStateRoot } from '../paths.js';

test('a removed action is pruned and does not return if reinstalled', () => {
  const root = mkdtempSync(join(tmpdir(), 'chosen-prune-'));
  setTestStateRoot(root);
  try {
    const dir = join(nexusRootDir(), 'actions'); mkdirSync(dir, { recursive: true });
    const file = join(dir, 'temporary.yaml');
    const action = 'version: action@1\nid: temporary\ntitle: { ko: 임시, en: Temporary }\nicon: chart.bar\nkind: look\nrun: { do: status }\n';
    writeFileSync(file, action);
    expect(saveChosenActions(root, ['status', 'temporary', 'ask'])).toBe(true);
    rmSync(file);
    expect(chosenActions(root, 'en').map(a => a.id)).toEqual(['status', 'ask']);
    writeFileSync(file, action);
    expect(chosenActions(root, 'en').map(a => a.id)).toEqual(['status', 'ask']);
  } finally { setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); }
});
