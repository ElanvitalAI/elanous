import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadRights } from './index.js';

const policy = new URL('../../../graphs/policies/brd.yaml', import.meta.url).pathname;

test('BRD action modules are distinct leaves and preserve the ordered rights table', () => {
  const source = readFileSync(policy, 'utf8');
  const refs = parse(source).rights.actions.flatMap((row: { include?: string }) => row.include ?? []);
  expect(refs).toEqual(['brd-cells.yaml', 'brd-communications.yaml']);
  for (const file of refs) {
    const rows = parse(readFileSync(join(dirname(policy), file), 'utf8'));
    expect(rows.every((row: { id: string; include?: string }) => row.id && !row.include)).toBe(true);
  }
  // SHA-256 of JSON.stringify(loadRights(...)) on fad85000ffbc, including descriptions, argv and denials.
  // PLACEHOLDER-PROOF-CELL-CREATORS (#46061): cell-add carries --contract (brd-cells.yaml) — the pin moves with that one row.
  const table = loadRights('graphs/policies/brd.yaml#rights');
  expect(new Bun.CryptoHasher('sha256').update(JSON.stringify(table)).digest('hex'))
    .toBe('4b7dc1418e3eae5da435f8ca34e58950015617f9948c0444b21cbe976b99a3b7');
});

test('a broken module cannot leave a partial action table', () => {
  const root = mkdtempSync(join(tmpdir(), 'rights-'));
  try {
    const source = readFileSync(policy, 'utf8');
    for (const file of ['brd.yaml', 'brd-communications.yaml']) {
      writeFileSync(join(root, file), readFileSync(join(dirname(policy), file)));
    }
    expect(() => loadRights('brd.yaml', root)).toThrow(/brd-cells/);
    for (const invalid of ['[]', '- include: brd.yaml', '- id: notify\n  describe: duplicate\n  steps: [{ port: eln, argv: [help] }]']) {
      writeFileSync(join(root, 'brd-cells.yaml'), invalid);
      expect(() => loadRights('brd.yaml', root)).toThrow();
    }
    writeFileSync(join(root, 'brd.yaml'), source.replace('brd-cells.yaml', '../outside.yaml'));
    expect(() => loadRights('brd.yaml', root)).toThrow(/invalid include/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
