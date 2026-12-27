// SPLIT-CHILD-PROOF-IN-ITS-OWN-COMMIT — a split child on a server opens no pull request; its finished work was thrown away for that
// (12-27: 11 goals in one hour). Its proof files are read in the commit HQ ships. Real git folders, the driver's own check.
// 출처: #45231
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { splitShardGap } from '../../../worker/fleet-child-harness.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPLIT-CHILD-PROOF-IN-ITS-OWN-COMMIT',
  title: 'A split child that opens no pull request is judged by its own commit',
  async run(ctx) {
    const folder = mkdtempSync(join(tmpdir(), 'split-own-'));
    const git = (cwd: string, args: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@localhost', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const shards = ['proof/pack.yaml', 'proof/scene.ts'];
      git(folder, ['init', '-q']);
      mkdirSync(join(folder, 'proof'));
      writeFileSync(join(folder, shards[0]!), 'a\n');
      git(folder, ['add', '-A']); git(folder, ['commit', '-qm', 'one']);
      writeFileSync(join(folder, shards[1]!), 'b\n');   // written, not committed: HQ would not ship it
      const half = splitShardGap(shards, 'done', null, folder, { git }, folder);
      git(folder, ['add', '-A']); git(folder, ['commit', '-qm', 'two']);
      const whole = splitShardGap(shards, 'done', null, folder, { git }, folder);
      const own = splitShardGap(shards, 'done', null, folder, { git });                       // a body that must open its PR and did not
      const named = splitShardGap(shards, 'done', 'owner/repo#12', folder, { git, prHead: () => ({ head: 'f'.repeat(40) }) as never }, folder);
      const broken = splitShardGap(shards, 'done', null, folder, { git }, join(folder, 'gone'));
      const checks: [string, boolean][] = [
        ['a proof file outside the commit is named', half === 'split child commit is missing its proof shards: proof/scene.ts'],
        ['the finished commit is accepted without a pull request', whole === null],
        ['a body that opens its own pull request still needs it', own?.includes('head unconfirmed') === true],
        ['with a pull request its head is read, not the folder', named?.includes('unreadable') === true],
        ['an unreadable folder is not accepted', broken?.includes('commit unreadable') === true],
      ];
      for (const [name, ok] of checks) ctx.recorder.event('split-child.check', { name, ok });
      const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length === 0 ? { ok: true as const } : simWorldFailure(failed.join('; '), JSON.stringify({ half, whole, own, named, broken }));
    } finally { rmSync(folder, { recursive: true, force: true }); }
  },
}];
