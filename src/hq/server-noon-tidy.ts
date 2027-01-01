import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, realpathSync, statfsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

/** A failed or interrupted attempt retains its claim for operator inspection, never silently reruns. */
export function serverNoonTidy(repo: string, state: string, now: Date): { before: number; after: number; seconds: number; freeBytes: number } | null {
  if (Number.isNaN(now.getTime())) throw new Error('invalid clock');
  if (now.getHours() !== 12 || now.getMinutes() !== 0) return null;
  const root = realpathSync(repo);
  if (root !== resolve(repo)) throw new Error('symlinked repository path refused');
  const git = (...args: string[]): string => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 20 * 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr || r.error?.message || r.status}`);
    return r.stdout.trim();
  };
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== root) throw new Error('not repository root');
  const gitDir = realpathSync(resolve(root, git('rev-parse', '--absolute-git-dir')));
  if (gitDir !== join(root, '.git')) throw new Error('linked or external git directory refused');
  if (git('config', '--local', '--get', 'maintenance.auto') !== 'false') throw new Error('maintenance.auto must be false');
  const gc = spawnSync('git', ['-C', root, 'config', '--local', '--get', 'gc.auto'], { encoding: 'utf8' });
  if (gc.status !== 1) throw new Error('gc.auto must be unset');
  const packs = (): number => {
    const text = git('count-objects', '-v');
    const match = /^packs: (\d+)$/m.exec(text);
    if (!match) throw new Error('git count-objects omitted packs');
    const n = Number(match[1]);
    if (!Number.isSafeInteger(n)) throw new Error('invalid pack count');
    return n;
  };
  mkdirSync(state, { recursive: true });
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const claim = join(state, day + '.claim');
  let fd: number;
  try { fd = openSync(claim, 'wx', 0o600); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw error;
  }
  try { writeFileSync(fd, JSON.stringify({ repo: root, day, pid: process.pid }) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  const started = Date.now();
  const before = packs();
  git('repack', '-a', '-d', '--keep-unreachable');
  const after = packs();
  const disk = statfsSync(root);
  const result = { before, after, seconds: (Date.now() - started) / 1000, freeBytes: disk.bavail * disk.bsize };
  const ledger = openSync(join(state, 'ledger.jsonl'), 'a', 0o600);
  try { appendFileSync(ledger, JSON.stringify({ day, repo: root, ...result }) + '\n'); fsyncSync(ledger); } finally { closeSync(ledger); }
  return result;
}
