import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnvelope } from './envelope.js';
import { lockedHash, type LockedCell } from './green-measure.js';
import { lockPartLists, makePartListChunk, PART_LIST_PATH, partListErrors, readPartLists } from './part-lists.js';

const cells = [{ cell: 'A', rows: [['C1', 'The door opens'], ['U1', 'The button is pressed']] as [string, string][] }];
const part = (row: string, text: string) => ({ row, part: text, kind: 'promise' as const, event: 'button', expect: text });
const answer = { cells: [{ cell: 'A', parts: [part('C1', 'opens'), part('U1', 'opens on press')] }] };

test('part lists reject missing, duplicate, unasked and incomplete promises', () => {
  expect(partListErrors(cells, answer)).toEqual([]);
  expect(partListErrors(cells, { cells: [{ cell: 'A', parts: [part('C1', 'opens')] }] }).join(' ')).toContain('missing row A U1');
  expect(partListErrors(cells, { cells: [{ cell: 'A', parts: [part('C1', 'opens'), part('C1', 'opens'), part('X', 'extra')] }] }).join(' ')).toContain('duplicate part');
  expect(partListErrors(cells, { cells: [{ cell: 'B', parts: [] }] }).join(' ')).toContain('unasked cell B');
  expect(partListErrors(cells, { cells: [{ cell: 'A', parts: [{ ...part('C1', 'opens'), expect: '' }, part('U1', 'press')] }] }).join(' ')).toContain('promise without event or expectation');
  expect(partListErrors(cells, { cells: [{ ...answer.cells[0], sha256: 'forged' }] }).join(' ')).toContain('unexpected cell field');
});

test('only the committed proposal is read and HQ seals each exact contract once', () => {
  const root = mkdtempSync(join(tmpdir(), 'part-list-git-')), repo = join(root, 'repo'), state = join(root, 'state'), old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = state;
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    mkdirSync(join(repo, 'src/ux-sim'), { recursive: true }); git('init', '-q'); git('commit', '--allow-empty', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const split = makePartListChunk({ batch: 'parts', captain: 'c', base, places: 1, size: cells.length, cells: [cells[0]!, { cell: 'B', rows: [['C1', 'The door closes']] }] });
    expect(split.envelopes).toHaveLength(2); expect(split.envelopes.every(e => parseEnvelope(e).ok && e.kind === 'part-lists' && e.gives === 'code' && !e.measurement)).toBe(true);
    writeFileSync(join(repo, PART_LIST_PATH), JSON.stringify(answer)); git('add', '-A'); git('commit', '-qm', 'proposal'); const head = git('rev-parse', 'HEAD');
    const accepted = readPartLists(repo, base, head, cells), file = join(root, 'lists.jsonl'), meta = { writtenBy: 'writer', secondReader: 'reader', now: new Date('2026-12-24T00:00:00Z') };
    expect(lockPartLists(file, accepted, meta)).toEqual(['A']); expect(lockPartLists(file, accepted, meta)).toEqual([]);
    const changed = [{ ...accepted[0]!, rows: [['C1', 'The door opens later'], ['U1', 'The button is pressed']] as [string, string][] }];
    expect(lockPartLists(file, changed, meta)).toEqual(['A']); const lines = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as LockedCell);
    expect(lines).toHaveLength(2); expect(lines.every(l => lockedHash(l) === l.sha256)).toBe(true);
    writeFileSync(join(repo, 'src/product.ts'), 'changed'); git('add', '-A'); git('commit', '-qm', 'extra'); expect(() => readPartLists(repo, base, git('rev-parse', 'HEAD'), cells)).toThrow('another file');
  } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; rmSync(root, { recursive: true, force: true }); }
});
