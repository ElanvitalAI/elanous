import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeUncalled } from '../gate-desk/product-reach.js';
import { readUncalled } from './uncalled-list.js';

test('a named place counts only when it is on main, is reached itself, is no test and names the file', () => {
  const root = mkdtempSync(join(tmpdir(), 'uncalled-')), now = new Date('2026-12-31T00:00:00Z');
  try {
    mkdirSync(join(root, 'gate-desk'));
    writeUncalled(join(root, 'gate-desk'), { main: 'a'.repeat(40), at: '2026-12-30T13:00:00Z', files: ['src/x.ts', 'src/y.ts'] });
    const texts: Record<string, string> = { 'src/live.ts': "load('x')", 'src/y.ts': "import './x.js'", 'src/other.ts': 'nothing', 'src/x.test.ts': "import './x.js'" };
    const git = ((args: string[]) => { const text = args[0] === 'log' ? 'later (#9)' : texts[args[1]!.split(':')[1]!]; return { status: text === undefined ? 128 : 0, stdout: text ?? '' }; }) as unknown as Parameters<typeof readUncalled>[1];
    const list = readUncalled(root, git, 'b'.repeat(40), now), why = (evidence: string, pr = 1) => list.why([{ pr, files: ['src/free.ts', 'src/x.ts'] }], evidence);
    expect(why('#1')).toContain('nothing in the product calls src/x.ts yet (main aaaaaaaaaaaa)');
    expect(why('#1\nsrc/x.ts is called by src/live.ts.')).toBeUndefined();
    for (const place of ['src/y.ts', 'src/other.ts', 'src/x.test.ts', 'src/gone.ts', 'src/x.ts']) expect(why(`src/x.ts is called by ${place}`)).toBeDefined();
    expect(why('src/z.ts is called by src/live.ts')).toBeDefined();
    expect(why('#9', 9)).toBeUndefined();
    expect(list.why([{ pr: 1, files: null }], '')).toBeUndefined();
    expect(() => readUncalled(root, git, 'b'.repeat(40), new Date('2027-01-03T00:00:00Z'))).toThrow('the last list is from');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
