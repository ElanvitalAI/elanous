import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import type { SimWorldScenario } from '../types.js';

const day = 86_400_000;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GIT-REF-HYGIENE-NARROW',
  title: 'Only old refs whose commit is held elsewhere are deleted, the way back is written first, and protected families stay',
  async run({ universeRoot, recorder }) {
    const policy = loadGitHygienePolicy();
    const now = Date.now(), old = policy.deletion.min_age_days + 1, fresh = policy.deletion.min_age_days - 1;
    const families = ['refs/op-keep/', 'refs/op-audit/', 'refs/op-clash/', 'refs/elanous/reaped/'];
    const root = join(universeRoot, 'git-ref-hygiene-narrow');
    mkdirSync(root, { recursive: true });
    const fixture = (label: string, count: number) => {
      const home = join(root, label), origin = join(home, 'origin.git'), repo = join(home, 'repo');
      mkdirSync(home, { recursive: true });
      git(home, 'init', '-q', '--bare', '--initial-branch=main', origin);
      git(home, 'init', '-q', '--initial-branch=main', repo);
      git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
      const base = git(repo, 'rev-parse', 'HEAD');
      git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'landed');
      git(repo, 'push', '-q', origin, 'HEAD:refs/heads/main', `${base}:refs/heads/mismatch`);
      git(repo, 'reset', '-q', '--hard', base);
      git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'only here');
      const missing = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'reset', '-q', '--hard', base);
      git(repo, 'remote', 'add', 'origin', 'https://github.com/sample/project.git');
      git(repo, 'config', `url.${origin}.insteadOf`, 'https://github.com/sample/project.git');
      const names = Array.from({ length: count }, (_, i) => `refs/remotes/origin/a${String(i).padStart(3, '0')}`);
      const young = 'refs/remotes/origin/young', mismatch = 'refs/remotes/origin/mismatch', kept = families.map(family => `${family}work`);
      for (const name of [...names, ...kept, young, 'refs/salvage/keep', 'refs/tags/keep']) git(repo, 'update-ref', name, base);
      git(repo, 'update-ref', mismatch, missing);
      for (const name of [...names, ...kept, mismatch]) utimesSync(join(repo, '.git', name), new Date(now - old * day), new Date(now - old * day));
      utimesSync(join(repo, '.git', young), new Date(now - fresh * day), new Date(now - fresh * day));
      const scoped = { ...policy, repos: { fixture: { paths: ['repo'], open_prs: false, ref_budget: 9999 } } };
      const list = () => git(repo, 'for-each-ref', '--format=%(refname)').split('\n');
      return { home, repo, base, names, young, mismatch, kept, missing, scoped, list };
    };
    const issues: string[] = [];
    if (policy.deletion.min_age_days !== 5) issues.push(`a name waits ${policy.deletion.min_age_days} days, not five`);
    // The preview changes nothing. The pass whose way back cannot be written deletes nothing either.
    const probe = fixture('no-way-back', 1);
    const before = probe.list();
    const preview = convergeGitHost(probe.scoped, now, probe.home, {}, true)[0];
    if (JSON.stringify(before) !== JSON.stringify(probe.list())) issues.push('preview changes refs');
    if (!preview?.deleted?.includes(probe.names[0]!)) issues.push('an old name whose commit is held elsewhere is not in the preview');
    for (const name of [probe.young, probe.mismatch, ...probe.kept]) if (preview?.deleted?.includes(name)) issues.push(`preview would delete ${name}`);
    mkdirSync(join(probe.repo, '.git', 'elanous-git-hygiene-deleted.jsonl'));
    const refused = convergeGitHost(probe.scoped, now, probe.home)[0];
    if (refused?.status !== 'error' || JSON.stringify(before) !== JSON.stringify(probe.list())) issues.push('a name went although its way back could not be written');
    const batch = fixture('batch', 501);
    const planned = convergeGitHost(batch.scoped, now, batch.home, {}, true)[0]?.deleted ?? [];
    recorder.event('git-ref-hygiene.preview', { planned: planned.length, refused: refused?.incident });
    const result = convergeGitHost(batch.scoped, now, batch.home)[0];
    const remaining = batch.list();
    const deleted = batch.names.filter(name => !remaining.includes(name));
    if (deleted.length !== 500) issues.push(`501 eligible refs: expected 500 deleted, got ${deleted.length}`);
    if (deleted.some(name => !planned.includes(name))) issues.push('deleted ref was not in preview');
    for (const name of ['refs/tags/keep', 'refs/salvage/keep', batch.young, batch.mismatch, ...batch.kept]) if (!remaining.includes(name)) issues.push(`protected ref deleted: ${name}`);
    if (git(batch.repo, 'rev-parse', batch.mismatch) !== batch.missing) issues.push('a commit that is only here lost its name');
    const manifest = join(batch.repo, '.git', 'elanous-git-hygiene-deleted.jsonl');
    const rows: Array<{ name: string; oid: string }> = existsSync(manifest) ? readFileSync(manifest, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    if (deleted.some(name => !rows.some(row => row.name === name && row.oid === batch.base))) issues.push('manifest does not record every deleted name and commit');
    const restore = rows.find(row => deleted.includes(row.name));
    let restored = false;
    if (restore) { git(batch.repo, 'update-ref', restore.name, restore.oid); restored = git(batch.repo, 'rev-parse', restore.name) === batch.base; }
    if (!restored) issues.push('manifest does not restore a deleted name at the same commit');
    recorder.event('git-ref-hygiene.result', { deleted: deleted.length, reported: result?.deleted?.length, restored, issues });
    return issues.length ? { ok: false, reason: issues.join('; '), diff: issues.join('; ') } : { ok: true };
  },
}];
