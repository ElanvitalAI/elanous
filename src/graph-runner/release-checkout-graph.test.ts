// A Weave of a release checkout may use our recipes only through the release program's own option, and only as the file the release commit
// holds. Every scene runs the real runner on real files and a real git repository in a temp folder; nothing is stubbed.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runGraph } from './runner.js';

// The shipped example with one handler recipe and one command recipe: the two things a Weave from outside may not use.
const example = resolve('graphs/weave-words-and-our-recipes');
const graphText = readFileSync(join(example, 'graph.yaml'), 'utf8');
const REFUSED = 'only allowed in verified shipped graphs';
const made: string[] = [];
const folder = (): string => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'release-checkout-'))); made.push(dir); return dir; };
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const git = (root: string, ...args: string[]): string => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const result = spawnSync('git', ['-C', root, '-c', 'user.name=release', '-c', 'user.email=release@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};
/** Puts the example graph and its commands into `dir`. */
const put = (dir: string): string => { mkdirSync(dir, { recursive: true }); cpSync(join(example, 'graph.yaml'), join(dir, 'graph.yaml')); cpSync(join(example, 'recipes.yaml'), join(dir, 'recipes.yaml')); return join(dir, 'graph.yaml'); };
/** A release checkout: its own repository with the graph in graphs/, and the commit it was cut as. `more` adds files to that commit. */
const checkout = (more: (root: string) => void = () => {}) => {
  const root = folder(), file = put(join(root, 'graphs', 'release'));
  more(root);
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'release');
  return { root, file, commit: git(root, 'rev-parse', 'HEAD') };
};
const run = (file: string, options: Parameters<typeof runGraph>[1] = {}) =>
  runGraph(file, { input: { syntheticLock: { occupied: false } }, deps: { root: folder() }, ...options });

test('the graph of the release commit in the release checkout runs its handler and its command', async () => {
  const { root, file, commit } = checkout();
  const result = await run(file, { releaseCheckout: { root, commit } });
  expect(result.status).toBe('done');
  expect(result.nodes.find(node => node.nodeId === 'command')?.output).toContain('weave-command-ran');
});

test('without the option the same file is refused, and madeByUs does not stand in for it', async () => {
  const { file } = checkout();
  await expect(run(file)).rejects.toThrow(REFUSED);
  await expect(run(file, { madeByUs: true })).rejects.toThrow(REFUSED);
});

test('a text changed after the release commit is refused', async () => {
  const { root, file, commit } = checkout();
  writeFileSync(file, `${graphText}\n# changed\n`);
  await expect(run(file, { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('the committed text is refused when the file in the checkout no longer holds it', async () => {
  const { root, file, commit } = checkout();
  writeFileSync(file, `${graphText}\n# changed\n`);
  await expect(run(file, { graphSource: graphText, releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('a committed file of the checkout outside graphs/ is refused', async () => {
  const { root, commit } = checkout(dir => { put(join(dir, 'other')); });
  await expect(run(join(root, 'other', 'graph.yaml'), { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('a link in graphs/ that leads out of graphs/ is refused', async () => {
  const { root, file, commit } = checkout(dir => { put(join(dir, 'other')); });
  rmSync(file);
  symlinkSync(join(root, 'other', 'graph.yaml'), file);
  expect(readFileSync(file, 'utf8')).toBe(graphText); // the link reads as the very text the commit holds at that path
  await expect(run(file, { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('a checkout whose HEAD moved off the release commit is refused', async () => {
  const { root, file, commit } = checkout();
  git(root, 'commit', '-q', '--allow-empty', '-m', 'after the release');
  await expect(run(file, { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('a folder git cannot answer for is refused', async () => {
  const { root, file, commit } = checkout();
  rmSync(join(root, '.git'), { recursive: true, force: true });
  await expect(run(file, { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('a folder inside another repository is not a release checkout', async () => {
  // The outer repository holds the same text at graphs/release/graph.yaml, so only «is this folder the top of its repository» says no.
  const { root, commit } = checkout(dir => { put(join(dir, 'member', 'graphs', 'release')); });
  await expect(run(join(root, 'member', 'graphs', 'release', 'graph.yaml'), { releaseCheckout: { root: join(root, 'member'), commit } })).rejects.toThrow(REFUSED);
});

test('the option does not open a member\'s text: not in another folder, not put into graphs/ of the checkout', async () => {
  const { root, commit } = checkout();
  const elsewhere = put(join(folder(), 'graphs', 'release'));
  await expect(run(elsewhere, { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
  const added = put(join(root, 'graphs', 'member'));
  await expect(run(added, { releaseCheckout: { root, commit } })).rejects.toThrow(REFUSED);
});

test('commands changed after the release commit are refused with the graph untouched', async () => {
  const { root, file, commit } = checkout();
  writeFileSync(join(dirname(file), 'recipes.yaml'), 'echo:\n  command: "printf not-the-release"\n');
  await expect(run(file, { releaseCheckout: { root, commit } })).rejects.toThrow('with the recipes.yaml beside the graph');
});
