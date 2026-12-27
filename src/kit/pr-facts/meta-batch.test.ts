import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrMeta } from '../../judge-butler/collector.js';
import { prMetaDir, readMeta, readMetaPr, writeMeta, writeMetaPr } from './meta-batch.js';

const root = mkdtempSync(join(tmpdir(), 'meta-batch-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const row = (head: string) => ({ head }) as PrMeta;

describe('one pull request is read from its own file', () => {
  const path = join(root, 'pr-meta.json');
  for (let pr = 1; pr <= 40; pr++) writeMetaPr(path, pr, row(`own-${pr}`));
  writeFileSync(path, JSON.stringify({ 7: row('old-7'), 900: row('old-900') }));
  const asked = (pr: number) => { const files: string[] = []; const got = readMetaPr(path, pr, file => { files.push(file); return readFileSync(file, 'utf8'); }); return { got, files }; };

  test('a number without a file asks the old single file and no other pull request', () => {
    const miss = asked(407841);
    expect(miss.got).toBeUndefined();
    expect(miss.files.filter(file => file !== path)).toEqual([join(prMetaDir(path), '407841.json')]);
  });
  test('selected writes preserve other PRs in the canonical and legacy views', () => {
    const file = join(root, 'split.json');
    writeMeta(file, { '1': row('one'), '2': row('two') });
    writeMeta(file, { '1': row('new') }, [1]);
    expect(readMetaPr(file, 1)?.head).toBe('new');
    expect(readMeta(file, [1, 2])).toEqual({ '1': row('new'), '2': row('two') });
    expect(readMeta(file)['2']?.head).toBe('two');
  });
  test('its own file wins and the old single file still answers', () => {
    expect(asked(7).got?.head).toBe('own-7');
    expect(asked(900).got?.head).toBe('old-900');
    expect(readMeta(path)['7']?.head).toBe('own-7');
    expect(readMeta(path)['900']?.head).toBe('old-900');
    expect(Object.keys(readMeta(path)).length).toBe(41);
  });
});
