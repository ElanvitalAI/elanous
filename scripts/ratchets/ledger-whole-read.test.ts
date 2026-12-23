// LEDGER-WHOLE-READ — runs on every land through the ratchet preflight (scripts/ratchets/*.test.ts).
import { expect, setDefaultTimeout, test } from 'bun:test';
setDefaultTimeout(60_000); // a whole-tree scan on a loaded server
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { growth } from './gh-door-spawn.js';
import { baseline, countWholeReads, DOOR_FILES, GUIDANCE, scan } from './ledger-whole-read.js';

test('counts calls, not comments, imports or the bounded reader', () => {
  expect(countWholeReads('const e = readResourceLedger(path); const f = r.readResourceLedger();')).toBe(2);
  expect(countWholeReads("// readResourceLedger(path)\n/**\n * readResourceLedger()\n */\nimport { readResourceLedger } from './resource-ledger.js';\nreadWorldView(path, now); // not readResourceLedger(path)")).toBe(0);
});

// REVIEW 12-23: a new read in any of these forms passed, and a comment alone was refused
test('a new reader is refused however it is written, and a comment is never one', () => {
  const root = mkdtempSync(join(tmpdir(), 'whole-read-'));
  try {
    const grown = (text: string): string[] => { mkdirSync(join(root, 'src'), { recursive: true }); writeFileSync(join(root, 'src/new.ts'), text); return growth(scan(root), {}); };
    for (const call of ['readResourceLedger (path);', 'const e = readResourceLedger\n  (path);', 'x(`${readResourceLedger( path )}`);', 'const e = readResourceLedger/* all */(path) as unknown;'])
      expect([call, grown(call)]).toEqual([call, ['src/new.ts 1 > 0']]);
    for (const note of ['const x = 1; /* readResourceLedger() */', '/*\nreadResourceLedger(path)\n*/\nconst x = 1;']) expect([note, grown(note)]).toEqual([note, []]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no file reads the whole resource ledger more often than today', () => {
  const base = baseline();
  expect(growth(scan(), base).map(g => `${g} — ${GUIDANCE}`)).toEqual([]);
  for (const f of DOOR_FILES) expect(base[f]).toBeUndefined();
});
