import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { missionHqBranchRefusal } from './mission-hq-branch.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hq-mission-')); dirs.push(dir);
  const result = spawnSync('git', ['init', '-q', '-b', 'fleet/shared', dir]);
  if (result.status !== 0) throw new Error('git init failed');
  return dir;
}
const line = (over: Record<string, unknown> = {}) => JSON.stringify({ missionId: '11111111-1111-4111-8111-111111111111', host: 'server-a', cell: 'CELL-A', version: '0.4.32', priority: 'P1', title: 'other',
  branch: 'fleet/shared', checkout: '/work', base: 'main', seat: 'TC', claim: false, at: new Date().toISOString(), ...over }) + '\n';
const taken = 'Branch fleet/shared is already registered on server-a';

describe('HQ mission branch guard', () => {
  test('HQ out of reach or a broken line holds no mission, and the readable lines still count', async () => {
    const cwd = checkout();
    expect(await missionHqBranchRefusal(cwd, undefined, () => { throw new Error('timeout'); })).toBeNull();
    expect(await missionHqBranchRefusal(cwd, undefined, () => ({ text: '{broken\n', host: 'server-b' }))).toBeNull();
    expect(await missionHqBranchRefusal(cwd, undefined, () => ({ text: `{broken\n${line()}`, host: 'server-b' }))).toBe(taken);
  });
  test('rejects whitespace and accepts an empty inbox or an unconfigured HQ', async () => {
    const cwd = checkout();
    expect(await missionHqBranchRefusal(cwd, '  ', () => null)).toBe('A duplicate override requires a nonblank reason');
    expect(await missionHqBranchRefusal(cwd, undefined, () => ({ text: '', host: 'server-b' }))).toBeNull();
    expect(await missionHqBranchRefusal(cwd, undefined, () => null)).toBeNull();
  });
  test('a mission that is over, or registered days ago, does not hold its branch; a running one does until a reason is given', async () => {
    const cwd = checkout();
    const ask = (text: string, reason?: string, over = false) => missionHqBranchRefusal(cwd, reason, () => ({ text, host: 'server-b', ended: () => over }));
    expect(await ask(line())).toBe(taken);
    expect(await ask(line(), 'parallel repair')).toBeNull();
    expect(await ask(line(), undefined, true)).toBeNull();
    expect(await ask(line({ at: '2026-12-16T22:16:45.560Z' }))).toBeNull();
    expect(await ask(line({ host: 'server-b' }))).toBeNull();
  });
  test('a detached checkout has no branch to hold', async () => {
    const cwd = checkout();
    spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'one']);
    spawnSync('git', ['-C', cwd, 'checkout', '-q', '--detach']);
    expect(await missionHqBranchRefusal(cwd, undefined, () => ({ text: line(), host: 'server-b' }))).toBeNull();
  });
});
