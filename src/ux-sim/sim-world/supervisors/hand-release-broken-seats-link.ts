import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const id = 'HAND-RELEASE-BROKEN-SEATS-LINK';
const script = `
import { Command } from 'commander';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGitCommand } from './src/git-fs/runner.ts';
import { prodInstanceRoot } from './src/instance/resolve.ts';
import { defaultSeatStateRoot } from './src/knowledge/docs-roots.ts';
import { loadHandReleasePolicy } from './src/kit/hand-release/index.ts';
import { liveHandReleaseDeps } from './src/kit/hand-release/live.ts';
import { registerWorkCommands } from './src/cli/work-cli.ts';
import { addItem, setWriterIf } from './src/release-loop/checklist.ts';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';

const [home, cell, mode] = process.argv.slice(1);
if (process.env.HOME !== home || !prodInstanceRoot().startsWith(home + '/')) throw Error('unexpected home');
const state = prodInstanceRoot();
process.env.ELANOUS_STATE_DIR = state;
setElanousConfigDir(state);

const seat = 'HAND-06', owner = 'OP', version = '0.4.20';
const policy = loadHandReleasePolicy();
const hq = join(dirname(defaultSeatStateRoot({})), policy.seatsDir, seat);
if (!hq.startsWith(home + '/')) throw Error('unexpected HQ');
mkdirSync(hq, { recursive: true });

const repo = join(home, 'repo');
const tree = join(hq, cell);
mkdirSync(repo, { recursive: true });
for (const args of [
  ['init', '-q'],
  ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', cell],
  ['worktree', 'add', '-q', '-b', cell, tree],
]) {
  const result = runGitCommand(repo, args);
  if (result.status !== 0) throw Error(result.stderr);
}

mkdirSync(state, { recursive: true });
const opsSeats = join(state, policy.seatsDir);
if (mode === 'dangling') {
  symlinkSync(join(home, 'missing-seats-target'), opsSeats);
} else if (mode === 'eloop') {
  symlinkSync(opsSeats, opsSeats);
} else if (mode === 'file') {
  writeFileSync(opsSeats, '');
} else {
  throw Error('unknown mode: ' + mode);
}

let seatDirThrew = false;
let seatDirError = '';
try {
  const deps = liveHandReleaseDeps(policy, { version });
  deps.seatDir(seat);
} catch (err) {
  seatDirThrew = true;
  seatDirError = err instanceof Error ? err.message : String(err);
}

addItem(version, { id: cell, title: 'Synthetic release', owner });
if (setWriterIf(version, cell, { expectedOwner: owner, expectedWriter: null, to: seat, actor: owner, reason: cell }).outcome !== 'swapped') throw Error('seed');

const cli = new Command();
registerWorkCommands(cli);
await cli.parseAsync(['work', 'release', cell, '--seat', seat, '--version', version, '--json'], { from: 'user' });

const treeUntouched = existsSync(tree);
console.error('PROBE_JSON:' + JSON.stringify({ seatDirThrew, seatDirError, treeUntouched }));
`;

export function brokenSeatsLinkProbe(mode: 'dangling' | 'eloop' | 'file' = 'dangling', root = tmpdir()) {
  const home = mkdtempSync(join(root, 'broken-seats-'));
  try {
    const result = spawnSync(process.execPath, ['-e', script, home, id, mode], {
      cwd: resolve(import.meta.dir, '../../../..'),
      encoding: 'utf8',
      env: { HOME: home, PATH: process.env.PATH, TMPDIR: home, NODE_ENV: 'production' },
    });
    if (result.error || !result.stdout.trim()) throw result.error ?? Error(result.stderr);
    const probeLine = result.stderr.split('\n').find(l => l.startsWith('PROBE_JSON:'));
    if (!probeLine || result.status === null) throw Error(result.stderr + result.stdout);
    const probe = JSON.parse(probeLine.slice('PROBE_JSON:'.length)) as {
      seatDirThrew: boolean;
      seatDirError: string;
      treeUntouched: boolean;
    };
    const release = JSON.parse(result.stdout) as {
      status: string;
      errors: string[];
      worktrees: unknown[];
    };
    return { ...probe, ...release, rc: result.status };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'seatDir throws on a dangling ops-state seats symlink and leaves the HQ hand tree untouched',
  async run(ctx) {
    const dangling = brokenSeatsLinkProbe('dangling', ctx.universeRoot);
    ctx.recorder.event('hand-release.broken-seats-link', dangling);
    const ok = dangling.seatDirThrew
      && dangling.treeUntouched
      && dangling.rc === 1
      && dangling.status === 'partial'
      && dangling.errors.some(e => e.startsWith('seat dir:'))
      && dangling.worktrees.length === 0;
    return ok
      ? { ok: true }
      : { ok: false, reason: 'broken-seats-link', diff: JSON.stringify(dangling) };
  },
}];
