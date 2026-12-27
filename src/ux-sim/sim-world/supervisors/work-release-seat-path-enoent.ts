import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const id = 'WORK-RELEASE-SEAT-PATH-ENOENT';
const script = `
import { Command } from 'commander';
import { existsSync, mkdirSync } from 'node:fs';
import { runGitCommand } from './src/git-fs/runner.ts';
import { dirname, join } from 'node:path';
import { prodInstanceRoot } from './src/instance/resolve.ts';
import { defaultSeatStateRoot } from './src/knowledge/docs-roots.ts';
import { loadHandReleasePolicy } from './src/kit/hand-release/index.ts';
import { registerWorkCommands } from './src/cli/work-cli.ts';
import { addItem, setWriterIf, listChecklist } from './src/release-loop/checklist.ts';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
const [home, cell, mode] = process.argv.slice(1);
if (process.env.HOME !== home || !prodInstanceRoot().startsWith(home + '/')) throw Error('unexpected home');
const state = mode === 'hq' ? prodInstanceRoot() : join(home, 'isolated');
process.env.ELANOUS_STATE_DIR = state;
setElanousConfigDir(state);
const seat = 'HAND-06', owner = 'OP', version = '0.4.20';
const { seatsDir } = loadHandReleasePolicy();
const hq = join(dirname(defaultSeatStateRoot({})), seatsDir, seat);
if (!hq.startsWith(home + '/')) throw Error('unexpected HQ');
mkdirSync(hq, { recursive: true });
const repo = join(home, 'repo');
const tree = join(hq, cell);
mkdirSync(repo);
for (const args of [
  ['init', '-q'],
  ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', cell],
  ['worktree', 'add', '-q', '-b', cell, tree],
]) {
  const result = runGitCommand(repo, args);
  if (result.status !== 0) throw Error(result.stderr);
}
mkdirSync(join(state, seatsDir), { recursive: true });
addItem(version, { id: cell, title: 'Synthetic release', owner });
if (setWriterIf(version, cell, { expectedOwner: owner, expectedWriter: null, to: seat, actor: owner, reason: cell }).outcome !== 'swapped') throw Error('seed');
const cli = new Command();
registerWorkCommands(cli);
await cli.parseAsync(['work', 'release', cell, '--seat', seat, '--version', version, '--json'], { from: 'user' });
const row = listChecklist(version).items.find(i => i.id === cell);
if (existsSync(tree) !== (mode === 'isolated')) throw Error('wrong worktree disposition');
// #56117 requires a missing seat to leave the claim untouched; only a resolved HQ hand is released.
if (!row || row.owner !== owner || (mode === 'hq' ? !!row.writer : row.writer?.seat !== seat)) throw Error('wrong claim disposition');
console.error('release verified');
`;

// Run the actual Commander action with a disposable HOME and no inherited live store overrides.
export function releaseProbe(mode: 'hq' | 'isolated', root = tmpdir()) {
  const home = mkdtempSync(join(root, 'release-'));
  try {
    const result = spawnSync(process.execPath, ['-e', script, home, id, mode], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
      env: { HOME: home, PATH: process.env.PATH, TMPDIR: home, NODE_ENV: 'production' },
    });
    if (result.error || !result.stdout.trim()) throw result.error ?? Error(result.stderr);
    if (!result.stderr.includes('release verified') || result.status === null) throw Error(result.stderr + result.stdout);
    return { ...JSON.parse(result.stdout), rc: result.status };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Hand release finds its HQ folder and respects isolated roots',
  async run(ctx) {
    const hq = releaseProbe('hq', ctx.universeRoot);
    const isolated = releaseProbe('isolated', ctx.universeRoot);
    ctx.recorder.event('work.release', { hq, isolated });
    const ok = hq.rc === 0 && hq.status === 'done' && hq.claim.writer === 'swapped' && hq.worktrees[0]?.removed === true
      && isolated.rc === 1 && isolated.errors.length === 1 && isolated.errors[0].includes('no seat directory') && !isolated.worktrees.length;
    return ok ? { ok: true } : { ok: false, reason: 'release-path', diff: JSON.stringify({ hq, isolated }) };
  },
}];
