// A-RECORDED-TEST-IS-FOUND-BY-ITS-TITLE: «the test is not in its file» stood in 272 cells on 12-31. In 81 of them the test was there: the record left the describe
// names out or had them in the other order. The report here is one that bun wrote, for a file with nested names.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { offloadOutPaths } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { deskReading } from '../../../release-loop/gone-fault-desk.js';
import type { SimWorldScenario } from '../types.js';

const FILE = 'lamp.test.ts', TEXT = `import { describe, expect, test } from 'bun:test';
describe('house', () => { describe('kitchen', () => { test('the lamp burns → bright', () => {}); test('the lamp breaks', () => { expect(1).toBe(2); }); test.skip('the lamp sleeps', () => {}); });
  test('the door shuts', () => {}); });
describe('garden', () => { test('the door shuts', () => { expect(1).toBe(2); }); test('one light', () => {}); });
describe('cellar', () => { test('twice', () => {}); test('twice', () => { expect(1).toBe(2); }); });
`;
const WANT: Readonly<Record<string, string | null>> = {
  'the lamp burns → bright': 'pass', 'house > kitchen > the lamp burns → bright': 'pass', 'kitchen > house > the lamp burns → bright': 'pass',
  'the lamp breaks': 'fail', 'house > kitchen > the lamp breaks': 'fail', 'the lamp sleeps': 'skip', 'garden > one light': 'pass',
  'garden > the door shuts': 'fail', 'house > the door shuts': 'pass',
  'house > the lamp breaks': 'fail',
  // Two tests fit: it could not be told. A name with other describe words or a part of a title is no test of the file.
  'the door shuts': 'unclear', 'twice': 'unclear', 'house > twice': null, 'attic > the lamp burns → bright': null, 'the lamp': null, 'no such test': null,
};

const run: SimWorldScenario['run'] = async ctx => {
  const root = join(ctx.universeRoot, 'recorded-title'), out = join(root, 'report.xml'); mkdirSync(root, { recursive: true });
  writeFileSync(join(root, FILE), TEXT);
  const said = spawnSync(process.execPath, ['test', `./${FILE}`, '--reporter=junit', `--reporter-outfile=${out}`], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  const job = { key: 'lamp-run', status: 'done', host: 'server-a', params: { file: FILE, snapshot: 'a'.repeat(40) }, result: { rc: said.status } } as unknown as Job, path = offloadOutPaths(root, job.key).stdout;
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, readFileSync(out, 'utf8'));
  const names = Object.keys(WANT), read = deskReading(job, root, names.map(name => `${FILE} > ${name}`));
  if (!read) return { ok: false, diff: 'the report of bun was not read' };
  const wrong = names.filter(name => read.cases[`${FILE} > ${name}`] !== WANT[name]).map(name => `«${name}»: expected ${WANT[name]}, observed ${read.cases[`${FILE} > ${name}`]}`);
  // A record without a test is measured by the file: here two tests fail, so it is not ended. Then the same file with only its good tests.
  const between = `${FILE} > unhandled error between tests: error: no such module`, of = (text: string): string | null | undefined => {
    writeFileSync(join(root, FILE), text); const ran = spawnSync(process.execPath, ['test', `./${FILE}`, '--reporter=junit', `--reporter-outfile=${out}`], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    writeFileSync(path, readFileSync(out, 'utf8')); return deskReading({ ...job, result: { rc: ran.status } } as unknown as Job, root, [between])?.cases[between]; };
  const bad = of(TEXT), good = of("import { test } from 'bun:test';\ntest('one light', () => {});\n"), late = of("import { test } from 'bun:test';\ntest('one light', () => {});\nqueueMicrotask(() => { throw new Error('between'); });\n");
  if (bad !== 'fail' || good !== 'pass' || late === 'pass') wrong.push(`an error between tests: with failing tests ${bad}, with good ones ${good}, with the error itself ${late}`);
  return wrong.length ? { ok: false, diff: wrong.join('\n') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-RECORDED-TEST-IS-FOUND-BY-ITS-TITLE', title: 'A recorded test is found in a run by its title, whatever order its describe names have', run }];
