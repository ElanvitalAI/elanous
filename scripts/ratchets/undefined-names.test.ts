// UNDEFINED-NAMES-BEFORE-LANDING: a name this change uses and nobody defines stops its landing; an old one, a type name and a broken check do not.
import { expect, setDefaultTimeout, test } from 'bun:test';
setDefaultTimeout(60_000);
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runUndefinedNamesGate, undefinedNames } from './undefined-names.js';

const names = (text: string, file = 'src/a.ts') => undefinedNames(new Map([[file, text]])).map(n => `${n.line} ${n.name}`);

function repo(run: (dir: string, write: (file: string, text: string) => void) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'undefined-names-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'));
    write('src/old.ts', 'export const a = () => neverDefined;\n');
    write('src/rollout.ts', "import { join, resolve } from 'node:path';\nconst policies = 'p';\nexport const feed = () => join(policies, 'f');\nexport const script = () => resolve('s');\n");
    git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'pr');
    run(dir, write);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the two lines of #49903: a merge dropped the import and the constant, the uses stayed', () => repo((dir, write) => {
  write('src/rollout.ts', "import { join } from 'node:path';\nexport const feed = () => join(policies, 'f');\nexport const script = () => resolve('s');\n");
  const said: string[] = [];
  expect(runUndefinedNamesGate({ cwd: dir, base: 'main', log: m => said.push(m) })).toBe(1);
  expect(said.slice(1)).toEqual(['  src/rollout.ts:2  policies', '  src/rollout.ts:3  resolve']);
}));

test('a name main already lacks is not this change\'s, and a new one beside it is', () => repo((dir, write) => {
  write('src/old.ts', 'export const a = () => neverDefined;\nexport const b = 1;\n');
  expect(runUndefinedNamesGate({ cwd: dir, base: 'main', log: () => {} })).toBe(0);
  const said: string[] = [];
  write('src/old.ts', 'export const a = () => neverDefined;\nexport const b = () => alsoMissing;\n');
  expect(runUndefinedNamesGate({ cwd: dir, base: 'main', log: m => said.push(m) })).toBe(1);
  expect(said.slice(1)).toEqual(['  src/old.ts:2  alsoMissing']);
}));

test('a check that breaks or runs out of time is not measured and holds nothing', () => repo((dir, write) => {
  write('src/rollout.ts', 'export const x = () => missing;\n');
  for (const opts of [{ base: 'no-such-ref' }, { base: 'main', limitMs: 1 }]) {
    const said: string[] = [];
    expect(runUndefinedNamesGate({ cwd: dir, ...opts, log: m => said.push(m) })).toBe(0);
    expect(said).toHaveLength(1); expect(said[0]).toStartWith('undefined-names: not measured, holds nothing');
  }
}));

test('imports, globals of the runtime and of the browser, and type names are not reported', () => {
  expect(names("import x, { y } from './gone.js';\nimport * as z from 'nowhere';\nx(y, z);\nBun.sleep(1); process.exit(Buffer.length); setImmediate(() => fetch('u')); document.title; __dirname;")).toEqual([]);
  expect(names('export const a = (b: Gone, c: Map<string, Lost.Inner>) => b as Missing;\ninterface I extends Nope { x: typeof b }\ntype T = Absent;\ndeclare const d: Other;')).toEqual([]);
  expect(names('export const v = <Panel title="t" />;\nconst o = { short };\nclass K extends Base {}', 'src/v.tsx')).toEqual(['1 Panel', '2 short', '3 Base']);
  expect(names('if (typeof maybe !== "undefined") { maybe(); }')).toEqual([]);
});

test('this change brings no name that is defined nowhere', () => { expect(runUndefinedNamesGate()).toBe(0); });
