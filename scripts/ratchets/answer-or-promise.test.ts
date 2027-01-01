import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { answersReadTooSoon, atOnceFiles, guardedFiles, programOf } from './answer-or-promise.js';

const NOBODY = 'no shipped code calls it';
const root = resolve(import.meta.dir, '../..');

test('MEMBER-SERVER-WAITS: nothing that guards members, money or keys reads an answer that has not come', () => {
  const files = guardedFiles(root);
  expect(files.map(file => file.split('/').at(-1))).toEqual(expect.arrayContaining(['members-api.ts', 'member-device-route.ts', 'relay-enrollment.ts', 'relay.ts', 'org-batch.ts']));
  expect(answersReadTooSoon(programOf(root, files), files, root)).toEqual([]);
}, 120_000);

/** Never given the store of the running server. */
const AT_ONCE: Readonly<Record<string, string>> = {
  'proprietary/members/pg/move-crowd.ts': 'fills an old file to try the move on',
  'src/cli/member-key-token-cli.ts': 'an operator at the old file; refuses where the member database is set',
  'src/nexus/members/member-connect-deletion-child.ts': 'a second process of a test, on the old file',
  'src/relay/relay-self-enroll-fixture.ts': 'a fixture of a test, on the old file',
  'src/nexus/members/cloud-secret-vault.ts': NOBODY,
  'src/nexus/members/member-files-store.ts': 'files of members beside the old file; members-api.ts makes it only where the member database is not set',
  'src/nexus/members/member-file-secure-open.ts': 'the quota ledger of member-files-store.ts',
  'src/nexus/members/member-file-space.ts': 'the folder and its bytes for member-files-store.ts',
};

test('MEMBER-SERVER-WAITS: shipped code that takes the store as answering at once is on a list, and the uncalled ones stay uncalled', () => {
  expect(atOnceFiles(root).sort()).toEqual(Object.keys(AT_ONCE).sort());
  const uncalled = Object.keys(AT_ONCE).filter(file => AT_ONCE[file] === NOBODY), names = uncalled.map(file => file.split('/').at(-1)!.replace(/\.ts$/, '.js'));
  const { stdout } = Bun.spawnSync(['git', 'grep', '-nF', ...names.flatMap(name => ['-e', `/${name}'`, '-e', `/${name}"`]), '--', 'src/*.ts', 'proprietary/*.ts'], { cwd: root });
  const callers = stdout.toString().trim().split('\n').filter(line => line && !/^(?:src\/ux-sim\/|[^:]*\.test\.ts:)/.test(line) && !uncalled.includes(line.split(':')[0]!));
  expect(callers).toEqual([]);
});

test('the check sees an answer read too soon, and lets a waited one and a running-work variable be', () => {
  const dir = mkdtempSync(join(root, 'tmp-answer-or-promise-')), file = join(dir, 'case.ts');
  try {
    writeFileSync(file, `type Later<T> = T | Promise<T>;
declare const store: { active(id: string): Later<boolean>; name(id: string): Later<string | null>; drop(id: string): Promise<void> };
declare let running: Promise<void> | undefined; declare function say(value: unknown): void;
export async function bad() { if (store.active('a')) return 1; if (!store.active('b')) return 2; const c = store.name('c') ?? 'd'; say(store.name('e')); store.drop('f'); return store.name('g') === null ? c : \`\${store.name('h')}\`; }
export async function good() { if (await store.active('a')) return 1; if (running) await running; void store.drop('b'); const c = store.name('c'); return (await c) ?? store.name('d'); }
`);
    expect(answersReadTooSoon(programOf(root, [file]), [file], dir).map(line => line.match(/'(\w)'/)![1])).toEqual(['a', 'b', 'c', 'e', 'f', 'g', 'h']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('ORG-CODE-ANSWER-WAITED: a check that always answers later is seen where it is read as yes or no', () => {
  const dir = mkdtempSync(join(root, 'tmp-answer-or-promise-')), file = join(dir, 'case.ts');
  try {
    writeFileSync(file, `declare function may(id: string): Promise<boolean>; declare let running: Promise<void> | null; declare const ids: string[];
export async function bad() { if (!may('a')) return 1; if (may('b')) return 2; const c = may('c') ? 1 : 2; const d = may('d') || c; const e = may('e') && d; if (may('f') === (1 as unknown)) return e; return ids.filter(async id => await may('g' + id)).some(id => may('h')); }
export async function good() { if (!await may('a')) return 1; if (running) return 2; const b = may('b'); await Promise.all([may('c')]); running ??= Promise.resolve(); return ids.filter(id => id) && await b; }
`);
    expect(answersReadTooSoon(programOf(root, [file]), [file], dir).flatMap(line => [line.match(/may\('(\w)'/)![1]]).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'g']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
