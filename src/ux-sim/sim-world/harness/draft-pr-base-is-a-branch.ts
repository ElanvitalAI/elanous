// DRAFT-PR-BASE-IS-A-BRANCH: a fleet body starts at the exact commit HQ sent. Its unfinished work must still become a draft pull request,
// which opens against a branch. Real: git, a remote, the door that opens the pull request. Synthetic: the service that stores it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import type { PrManager } from '../../../autopilot/pr-manager.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DRAFT-PR-BASE-IS-A-BRANCH',
  title: 'Work that started at a commit is saved as a draft against the default branch; a base that is nowhere is still refused',
  async run(ctx) {
    const remote = join(ctx.universeRoot, 'remote.git'), repo = join(ctx.universeRoot, 'repo');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = (text: string) => { writeFileSync(join(repo, 'part.ts'), text); git('add', '.'); git('commit', '-qm', text); return git('rev-parse', 'HEAD'); };
    mkdirSync(repo, { recursive: true });
    git('init', '-q', '-b', 'main'); git('init', '-q', '--bare', remote); git('remote', 'add', 'origin', remote);
    const base = commit('export const part = 1;'); git('push', '-qu', 'origin', 'main');
    commit('export const part = 2;'); git('push', '-q'); // main moves on while the body works
    git('switch', '-qc', 'body', base); commit('export const half = 1;');
    const opened: (string | undefined)[] = [];
    const seams = defaultSeams({ prManager: { upsertPr: (o: { base?: string }) => { opened.push(o.base); return { ok: true, url: 'https://example.invalid/pull/1' }; } } as unknown as PrManager });
    const open = (from: string) => seams.openPr({ title: 'half', body: 'half', head: 'body', base: from, draft: true, cwd: repo }).then(() => 'opened', (e: Error) => e.message);
    const got = [await open(base), await open('no-such-branch')];
    ctx.recorder.event('draft', { got, opened });
    return got[0] === 'opened' && opened.length === 1 && opened[0] === 'main' && got[1]!.includes('no-such-branch') ? { ok: true }
      : { ok: false, reason: 'unfinished work got no draft, or a base that is nowhere was let through', diff: JSON.stringify({ got, opened }) };
  },
}];
