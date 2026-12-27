import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveFleetHeadAtHq, type HqBundleTransport } from './fleet-hq-save.js';

test('HQ anchors a server-only commit once, and failure or an empty answer cannot authorize deletion', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-hq-save-test-'));
  try {
    const tree = join(root, 'worker'), hq = join(root, 'hq'), repo = join(hq, 'elanous-hq', 'repo.git');
    mkdirSync(tree); mkdirSync(join(hq, 'elanous-hq'), { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(tree, 'init', '-q'); git(tree, 'config', 'user.name', 'Test'); git(tree, 'config', 'user.email', 'test@example.test');
    writeFileSync(join(tree, 'work'), 'kept at headquarters\n'); git(tree, 'add', 'work'); git(tree, 'commit', '-qm', 'work');
    const sha = git(tree, 'rev-parse', 'HEAD'); git(root, 'init', '-q', '--bare', repo);
    const transport: HqBundleTransport = (_host, script, bundle) => {
      const fd = openSync(bundle, 'r');
      try { const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], env: { ...process.env, HOME: hq } }); return { status: r.status, stdout: r.stdout ?? '' }; }
      finally { closeSync(fd); }
    };
    const saved = saveFleetHeadAtHq(tree, sha, { host: 'test-hq', transport });
    expect(saved).toEqual({ ok: true, where: `hq:test-hq:refs/elanous/reaped/${sha}` });
    expect(git(root, `--git-dir=${repo}`, 'show', `${sha}:work`)).toBe('kept at headquarters');
    const ref = join(repo, 'refs', 'elanous', 'reaped', sha), before = statSync(ref);
    expect(saveFleetHeadAtHq(tree, sha, { host: 'test-hq', transport })).toEqual(saved);
    const after = statSync(ref); expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(saveFleetHeadAtHq(tree, sha, { host: 'test-hq', transport: () => ({ status: null, stdout: '' }) })).toEqual({ ok: false, why: 'hq-fetch-failed' });
    expect(saveFleetHeadAtHq(tree, sha, { host: 'test-hq', transport: () => ({ status: 0, stdout: '' }) })).toEqual({ ok: false, why: 'hq-fetch-failed' });
    expect(saveFleetHeadAtHq(tree, sha, { host: 'bad host', transport })).toEqual({ ok: false, why: 'hq-unavailable' });
    expect(saveFleetHeadAtHq(tree, 'unknown', { host: 'test-hq', transport })).toEqual({ ok: false, why: 'hq-head-invalid' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
