import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redKeptAtHq } from './pregate-red.js';

const root = mkdtempSync(join(tmpdir(), 'red-kept-')), lane = join(root, 'evidence', 'PREGATE-RED');
afterAll(() => rmSync(root, { recursive: true, force: true }));
const keep = (name: string, files: Record<string, string>): string => {
  const dir = join(lane, name); mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return join(dir, 'receipt.json');
};

test('a red kept at HQ is read at HQ, with its raw output and its junit file', () => {
  const path = keep('65565-9c78add499f9-server-a', { 'receipt.json': '{"status":"RED"}', 'focused.raw': 'made-up output', 'focused.junit.xml': '<testsuites/>' });
  expect(redKeptAtHq(path, lane)).toEqual({ receipt: '{"status":"RED"}', focused: 'made-up output', focusedJunit: '<testsuites/>' });
  const bare = keep('65533-f16d3da2efcc-server-b', { 'receipt.json': '{"status":"RED"}' });
  expect(redKeptAtHq(bare, lane)).toEqual({ receipt: '{"status":"RED"}', focused: '' });
});

test('a path that is not a receipt of that folder is left to the server, as before', () => {
  const kept = keep('1-aaaaaaaaaaaa-server-a', { 'receipt.json': '{}' });
  expect(redKeptAtHq('/var/tmp/elanous-gate-remote-x/t/receipt.json', lane)).toBeUndefined();
  expect(redKeptAtHq(join(lane, 'receipt.json'), lane)).toBeUndefined();                       // not in a folder of one check
  expect(redKeptAtHq(join(lane, '1-aaaaaaaaaaaa-server-a', 'deeper', 'receipt.json'), lane)).toBeUndefined();
  expect(redKeptAtHq(kept.replace('receipt.json', 'SUMMARY.json'), lane)).toBeUndefined();   // another file of the folder
  expect(redKeptAtHq(join(root, 'evidence', 'PREGATE-GREEN', '1-aaaaaaaaaaaa-server-a', 'receipt.json'), lane)).toBeUndefined();
  expect(redKeptAtHq(join(lane, 'a b', 'receipt.json'), lane)).toBeUndefined();                // a name the lane never writes
});

test('a receipt of that folder that is gone is «not readable here», and no server is asked for a path of HQ', () => {
  expect(redKeptAtHq(join(lane, '2-bbbbbbbbbbbb-server-c', 'receipt.json'), lane)).toBeNull();
});
