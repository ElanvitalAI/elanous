// LARGE-FILE-LETS-GO: a process that reads a large file again and again, and then waits, must not hold what it read.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readConductorLedger } from './fleet-conductor/ledger-file.js';
import { readLargeJson } from './large-json.js';

const dir = mkdtempSync(join(tmpdir(), 'large-json-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Memory after the first read and after eight, of a process of its own. */
function held(file: string, read: string): { one: number; eight: number } {
  const script = join(dir, 'read.ts');
  writeFileSync(script, `import { readFileSync } from 'node:fs';
import { readLargeJson } from ${JSON.stringify(resolve(import.meta.dir, 'large-json.ts'))};
const file = process.argv[2]!, rss = () => process.memoryUsage().rss, at: number[] = [];
for (let i = 0; i < 8; i++) { const v = ${read}; if (!v.goals) throw new Error('empty'); at.push(rss()); }
console.log(JSON.stringify({ one: at[0], eight: at[7] }));`);
  const r = Bun.spawnSync([process.execPath, script, file]);
  expect(r.stderr.toString()).toBe('');
  return JSON.parse(r.stdout.toString()) as { one: number; eight: number };
}

test('eight reads of a large ledger leave no more behind than one; read as before they pile up', () => {
  const file = join(dir, 'ledger.json');
  // Korean words, as the goals have: the text takes two bytes for each character.
  writeFileSync(file, JSON.stringify({ goals: Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`G-${i}`, { id: `G-${i}`, goal: `${i} ${'고침을 끝까지 확인한다. '.repeat(300)}` }])) }));
  const before = held(file, "JSON.parse(readFileSync(file, 'utf8'))"), now = held(file, 'readLargeJson(file)');
  expect(before.eight > now.eight * 2).toBe(true);
  expect(now.eight < now.one * 2).toBe(true);
}, 60_000);

test('it answers and fails as the plain read does; the conductor still tells a missing ledger from an unreadable one', () => {
  const good = join(dir, 'good.json'), bad = join(dir, 'bad.json');
  writeFileSync(good, '{"goals":{"A":{"id":"A"}}}'); writeFileSync(bad, '{"goals":');
  expect<unknown>(readLargeJson(good)).toEqual({ goals: { A: { id: 'A' } } });
  expect(() => readLargeJson(bad)).toThrow();
  expect(() => readLargeJson(join(dir, 'none.json'))).toThrow(/ENOENT/u);
  expect<unknown>(readConductorLedger(join(dir, 'none.json'))).toEqual({});
  expect(() => readConductorLedger(bad)).toThrow(/Unreadable conductor ledger/u);
});
