import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageReleaseNotes } from '../cli/release-cli.js';
import { customerCutsBefore } from './last-customer-cut.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'customer-cut-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const file = (path: string, data: unknown) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), typeof data === 'string' ? data : JSON.stringify(data)); };
const published = (v: string, sourceCommit: string) => file(`release/${v}/release.json`, { version: v, publishedAt: '2026-12-27T21:02:51Z', sourceCommit });
const updated = (v: string, sha: string, feed: object = { status: 'done', exit: 0 }) => { file(`release/${v}/cut.sha`, sha + '\n'); file(`release-graph/${v}/state.json`, { steps: { 'desktop-feed-publish': feed } }); };
const sha = (c: string) => c.repeat(40);

test('a version whose app update went out counts although the public copy was held', () => {
  published('0.4.30', sha('a')); updated('0.4.32', sha('b')); updated('0.4.33', sha('c'));
  expect(customerCutsBefore('0.5.1', root)).toEqual([{ version: '0.4.33', commit: sha('c') }, { version: '0.4.32', commit: sha('b') }, { version: '0.4.30', commit: sha('a') }]);
});

test('a version that did not go out, a later one and unreadable records do not count', () => {
  published('0.4.30', sha('a')); updated('0.5.1', sha('b')); updated('0.4.34', sha('c'), { status: 'pending' }); updated('0.4.33', sha('d'), { status: 'done', exit: 1 });
  updated('0.4.32', sha('e'), { status: 'done', exit: 0, held: { by: 'OP' } }); updated('0.4.31', 'not a commit'); file('release-graph/0.4.29/state.json', '{'); file('release/0.4.29/cut.sha', sha('f'));
  expect(customerCutsBefore('0.5.1', root).map(c => c.version)).toEqual(['0.4.30']);
  expect(customerCutsBefore('0.4.30', root)).toEqual([]);
});

test('the notes tell only what is new since the version customers have', async () => {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 's@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 's@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env }).trim();
  const land = (title: string) => { file('apps/desktop/a.ts', `// ${title}`); git('add', 'apps/desktop/a.ts'); git('commit', '-qm', title); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  file('release/0.5.1-draft.md', '# Elanous 0.5.1\n\n## What you get\n\n## Feat\n\n## Fix\n\n\n## Known issues\n\n- One is known.\n\n## Security\n');
  git('add', 'release/0.5.1-draft.md'); git('commit', '-qm', 'Draft');
  published('0.4.30', land('Start')); updated('0.4.33', land('Reopen the browser tabs (#7)'));
  const to = land('Tidy the browser bar (#8)');
  file('redactions.tsv', 'Example Customer\tCustomer\n');
  const stage = (out: string) => { let asked = ''; return stageReleaseNotes({ version: '0.5.1', to, out: join(root, out) }, { cwd: root, root, ledgerRoot: root, redactionsPath: join(root, 'redactions.tsv'),
    callLLM: async prompt => { asked = prompt; return '- The browser bar is tidy.'; } }).then(receipt => ({ receipt, asked })); };
  const { receipt, asked } = await stage('notes.md');
  expect(receipt.commits).toBe(1);
  expect(readFileSync(join(root, 'notes.md'), 'utf8')).toBe('# Elanous 0.5.1\n\n## What you get\n\n- The browser bar is tidy.\n\n## Known issues\n\n- One is known.\n');
  expect(asked).toContain('Tidy the browser bar'); expect(asked).not.toContain('Reopen the browser tabs');
  // A cut that this checkout does not have must not stop the release: the next older one is taken.
  updated('0.4.33', sha('c'));
  expect((await stage('older.md')).receipt.commits).toBe(2);
  // Nothing at all is recorded: the release goes on with the neutral sentence, and the receipt says why.
  rmSync(join(root, 'release'), { recursive: true });
  const none = await stage('none.md');
  expect(none.receipt.notesWarning).toContain('no earlier version was found'); expect(none.asked).toBe('');
  expect(readFileSync(join(root, 'none.md'), 'utf8')).toContain('stability and usability improvements');
});
