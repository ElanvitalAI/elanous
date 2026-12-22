#!/usr/bin/env bun
/** compare-failures.ts [--ratchet] [--json] <head> [<main>] — prints `NEW|PREEXISTING|UNKNOWN <file> > <test>` lines.
 *  <head> and <main> each name one run of bun's tests: <name>.log its output, <name>.xml its junit file (absent = the run was cut),
 *  <name>.list the test files it was given, one a line.
 *  --ratchet also prints `GROWN <test> :: <violation this head adds>` and `DIFFERS <test>` (another output, no list to compare).
 *  --json prints the whole answer as one object instead.
 *  rc 0 = every failure is main's too · 1 = a new one · 3 = no new one, but one could not be judged (or none was read). */
import { existsSync, readFileSync } from 'node:fs';
import { compareFailures, type TestRun } from '../../src/kit/gate-desk/failure-compare.js';

const args = process.argv.slice(2), ratchet = args.includes('--ratchet');
const [head, base] = args.filter(a => !a.startsWith('--'));
const read = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : null;
const run = (name: string): TestRun => {
  const list = read(name + '.list');
  return { log: read(name + '.log') ?? '', junit: read(name + '.xml'), ...(list === null ? {} : { files: list.split('\n').filter(Boolean) }) };
};
if (!head || !existsSync(head + '.log')) { console.error('usage: compare-failures.ts [--ratchet] [--json] <head> [<main>]'); process.exit(2); }
const r = compareFailures(run(head), base ? run(base) : null, ratchet);
if (args.includes('--json')) console.log(JSON.stringify(r));
else for (const [label, names] of [['NEW', r.fresh], ['UNKNOWN', r.unknown], ['PREEXISTING', r.preexisting], ['DIFFERS', r.differs]] as const)
  for (const name of names) console.log(label, name);
if (!args.includes('--json')) for (const [name, items] of Object.entries(r.grown)) for (const item of items) console.log('GROWN', name, '::', item);
process.exit(r.fresh.length ? 1 : r.unknown.length || !r.all.length ? 3 : 0);
