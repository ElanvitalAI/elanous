import { expect, test, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { configuredShallowDeepen, defaultPrCreateGuard, gitFailureCause, type CmdRunner } from './pr-manager.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pr-guard-shallow-'));
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const work = join(root, 'work');
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: join(root, 'config'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { encoding: 'utf8', env });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '--bare', '--initial-branch=main', origin);
  git('clone', origin, seed);
  git('-C', seed, 'config', 'user.name', 'Test'); git('-C', seed, 'config', 'user.email', 'test@example.test');
  writeFileSync(join(seed, 'base.txt'), 'base');
  git('-C', seed, 'add', '.'); git('-C', seed, 'commit', '-m', 'base'); git('-C', seed, 'push', 'origin', 'main');
  git('clone', '--depth=1', '--branch=main', `file://${origin}`, work);
  git('-C', work, 'config', 'user.name', 'Test'); git('-C', work, 'config', 'user.email', 'test@example.test');
  git('-C', work, 'checkout', '-b', 'feature');
  writeFileSync(join(work, 'change.txt'), 'feature');
  git('-C', work, 'add', '.'); git('-C', work, 'commit', '-m', 'feature');
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(seed, 'base.txt'), `base ${i}`);
    git('-C', seed, 'commit', '-am', `main ${i}`);
  }
  git('-C', seed, 'push', 'origin', 'main');
  git('-C', work, 'fetch', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const calls: string[][] = [];
  const run: CmdRunner = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') return { ok: true, out: '[]' };
    const r = spawnSync(cmd, [...args], { encoding: 'utf8', env });
    return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  return { root, work, seed, git, run, calls };
}

test('shallow missing merge base deepens once and checks actual changed files', () => {
  const f = fixture();
  try {
    const before = spawnSync('git', ['-C', f.work, 'diff', '--name-only', 'origin/main...HEAD'], { encoding: 'utf8' });
    expect(before.stderr).toContain('no merge base');
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      let candidateOutput = '';
      const run: CmdRunner = (cmd, args, opts) => {
        const result = f.run(cmd, args, opts);
        if (args.includes('--name-only') && result.ok) candidateOutput = result.out;
        return result;
      };
      const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'main', seat: null, body: '' }, run);
      expect(verdict.status).toBe('allow');
      expect(f.calls.filter(call => call.includes('--deepen=200'))).toEqual([
        ['git', '-C', f.work, 'fetch', '--deepen=200', 'origin', 'main'],
      ]);
      expect(candidateOutput).toBe('change.txt\0');
      expect(log.mock.calls).toContainEqual(['pr.land', 'open-pr-census-start', { candidateFileCount: 1 }]);
    } finally { log.mockRestore(); }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('deepens both sides when feature and base histories are shallow', () => {
  const f = fixture();
  try {
    f.git('-C', f.seed, 'checkout', '-b', 'feature', 'HEAD~4');
    for (let i = 0; i < 4; i++) {
      writeFileSync(join(f.seed, 'feature.txt'), `feature ${i}`);
      f.git('-C', f.seed, 'add', '.'); f.git('-C', f.seed, 'commit', '-m', `feature ${i}`);
    }
    f.git('-C', f.seed, 'push', 'origin', 'feature');
    for (const upstream of ['feature', 'none', 'main']) {
      const work = join(f.root, `both-shallow-${upstream}`);
      f.git('clone', '--depth=1', '--branch=feature', `file://${join(f.root, 'origin.git')}`, work);
      if (upstream === 'none') f.git('-C', work, 'branch', '--unset-upstream');
      f.calls.length = 0;
      f.git('-C', work, 'fetch', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
      if (upstream === 'main') {
        f.git('-C', work, 'config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
        f.git('-C', work, 'branch', '--set-upstream-to=origin/main', 'feature');
        expect(f.git('-C', work, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main');
      }
      expect(f.git('-C', work, 'rev-parse', '--is-shallow-repository')).toBe('true');
      const boundaries = readFileSync(join(work, '.git', 'shallow'), 'utf8').trim().split('\n');
      expect(boundaries).toContain(f.git('-C', work, 'rev-parse', 'HEAD'));
      expect(boundaries).toContain(f.git('-C', work, 'rev-parse', 'origin/main'));
      f.git('-C', work, 'config', 'user.name', 'Test'); f.git('-C', work, 'config', 'user.email', 'test@example.test');
      f.git('-C', work, 'commit', '--allow-empty', '-m', 'local work');
      const before = spawnSync('git', ['-C', work, 'diff', '--name-only', 'origin/main...HEAD'], { encoding: 'utf8' });
      expect(before.stderr).toContain('no merge base');
      let files = '';
      const run: CmdRunner = (cmd, args, opts) => {
        const result = f.run(cmd, args, opts);
        if (args.includes('--name-only') && result.ok) files = result.out;
        return result;
      };
      const verdict = defaultPrCreateGuard({ cwd: work, base: 'main', seat: null, body: '' }, run);
      expect(verdict.status).toBe('allow');
      expect(files).toBe('feature.txt\0');
      expect(f.calls.filter(call => call.includes('--deepen=200'))).toEqual([
        ['git', '-C', work, 'fetch', '--deepen=200', 'origin', 'main', 'feature'],
      ]);
    }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('remote tracking base is used even when local main is absent', () => {
  const f = fixture();
  try {
    f.git('-C', f.work, 'branch', '-D', 'main');
    const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'main', seat: null, body: '' }, f.run);
    expect(verdict.status).toBe('allow');
    expect(f.calls.some(call => call.includes('origin/main...HEAD'))).toBe(true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed retry preserves the git error in the refusal and log', () => {
  const f = fixture();
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    f.git('-C', f.seed, 'checkout', '--orphan', 'unrelated');
    f.git('-C', f.seed, 'commit', '--allow-empty', '-m', 'unrelated root');
    f.git('-C', f.seed, 'push', '--force', 'origin', 'HEAD:main');
    f.git('-C', f.work, 'fetch', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    const head = f.git('-C', f.work, 'rev-parse', 'HEAD');
    const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'main', seat: null, body: '' }, f.run);
    expect(f.calls.filter(call => call.includes('--deepen=200'))).toHaveLength(1);
    expect(f.calls.filter(call => call.includes('--name-only'))).toHaveLength(2);
    expect(f.git('-C', f.work, 'rev-parse', 'HEAD')).toBe(head);
    expect(verdict).toMatchObject({ status: 'unknown', reasons: [{ code: 'candidate-unknown', detail: expect.stringContaining('no merge base') }] });
    expect(log.mock.calls).toContainEqual(['pr.tool', 'guard-refuse', { status: 'unknown', reasons: verdict.reasons }]);
  } finally { log.mockRestore(); rmSync(f.root, { recursive: true, force: true }); }
});

test('failed deepen retries diff and preserves the first fetch error line', () => {
  const f = fixture();
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    f.git('-C', f.work, 'remote', 'set-url', 'origin', join(f.root, 'missing.git'));
    const head = f.git('-C', f.work, 'rev-parse', 'HEAD');
    let fetchError = '';
    const run: CmdRunner = (cmd, args, opts) => {
      const result = f.run(cmd, args, opts);
      if (args.includes('--deepen=200')) fetchError = result.err ?? '';
      return result;
    };
    const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'main', seat: null, body: '' }, run);
    expect(fetchError).toContain('does not appear to be a git repository');
    expect(verdict).toMatchObject({ status: 'unknown', reasons: [{ code: 'candidate-unknown', detail: fetchError.split(/\r?\n/)[0] }] });
    expect(log.mock.calls).toContainEqual(['pr.tool', 'guard-refuse', { status: 'unknown', reasons: verdict.reasons }]);
    expect(f.calls.filter(call => call.includes('--deepen=200'))).toHaveLength(1);
    expect(f.calls.filter(call => call.includes('--name-only'))).toHaveLength(2);
    expect(f.git('-C', f.work, 'rev-parse', 'HEAD')).toBe(head);
  } finally { log.mockRestore(); rmSync(f.root, { recursive: true, force: true }); }
});

test('multiline fetch failure preserves authentication error in refusal and log', () => {
  const f = fixture();
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    const stderr = 'warning: credential helper unavailable\nfatal: Authentication failed\n';
    const run: CmdRunner = (cmd, args, opts) => {
      if (args.includes('--deepen=200')) {
        f.calls.push([cmd, ...args]);
        return { ok: false, out: '', err: stderr };
      }
      return f.run(cmd, args, opts);
    };
    const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'main', seat: null, body: '' }, run);
    expect(verdict).toMatchObject({ status: 'unknown', reasons: [{ code: 'candidate-unknown', detail: 'fatal: Authentication failed' }] });
    expect(log.mock.calls).toContainEqual(['pr.tool', 'guard-refuse', { status: 'unknown', reasons: [{ code: 'candidate-unknown', detail: 'fatal: Authentication failed' }] }]);
    expect(f.calls.filter(call => call.includes('--deepen=200'))).toHaveLength(1);
    expect(f.calls.filter(call => call.includes('--name-only'))).toHaveLength(2);
  } finally { log.mockRestore(); rmSync(f.root, { recursive: true, force: true }); }
});

test('other diff errors and non-shallow repositories do not deepen', () => {
  for (const shallow of [true, false]) {
    const calls: string[][] = [];
    const run: CmdRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args.includes('--verify')) return { ok: false, out: '' };
      if (args.includes('--is-shallow-repository')) return { ok: true, out: shallow ? 'true\n' : 'false\n' };
      return { ok: false, out: '', err: shallow ? 'fatal: bad revision' : 'fatal: no merge base' };
    };
    const verdict = defaultPrCreateGuard({ cwd: '/unused', base: 'main', seat: null, body: '' }, run);
    expect(verdict.reasons[0]?.detail).toContain(shallow ? 'bad revision' : 'no merge base');
    expect(calls.some(call => call.some(arg => arg.startsWith('--deepen=')))).toBe(false);
  }
});

test('keeps an explicit tracking ref and falls back to a missing local base', () => {
  for (const base of ['origin/main', 'main']) {
    const calls: string[][] = [];
    const run: CmdRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args.includes('--verify')) return { ok: base === 'origin/main', out: '' };
      if (args.includes('--name-only')) return { ok: false, out: '', err: 'fatal: bad revision\nextra detail' };
      return { ok: false, out: '' };
    };
    const verdict = defaultPrCreateGuard({ cwd: '/unused', base, seat: null, body: '' }, run);
    const selected = base;
    expect(calls.some(call => call.includes(`${selected}...HEAD`))).toBe(true);
    expect(calls.some(call => call.some(arg => arg.includes('origin/origin/')))).toBe(false);
    expect(verdict.reasons[0]?.detail).toBe('fatal: bad revision');
  }
});

test('missing diff output retains the original fail-closed candidate reason', () => {
  const run: CmdRunner = () => ({ ok: false, out: '' });
  const verdict = defaultPrCreateGuard({ cwd: '/unused', base: 'main', seat: null, body: '' }, run);
  expect(verdict).toEqual({ status: 'unknown', reasons: [{ code: 'candidate-unknown', detail: '새 PR 변경 파일을 확인할 수 없음' }], warnings: [] });
});

test('the cause line skips warning/hint noise and the deepen count is a config value', () => {
  expect(gitFailureCause({ ok: false, out: '', err: 'warning: a\nhint: b\nremote: c\nerror: d\nfatal: e\n' })).toBe('error: d');
  expect(gitFailureCause({ ok: false, out: '', err: 'warning: a\nremote: rejected\n' })).toBe('remote: rejected');
  expect(gitFailureCause({ ok: false, out: '', err: 'warning: only\n' })).toBe('warning: only');
  expect(gitFailureCause({ ok: false, out: '' })).toBeUndefined();
  expect(configuredShallowDeepen({})).toBe(200);
  expect(configuredShallowDeepen({ prTool: { shallowDeepen: 500 } })).toBe(500);
  expect(configuredShallowDeepen({ prTool: { shallowDeepen: -1 } })).toBe(200);
});

test('an explicit non-origin remote-tracking base deepens that remote', () => {
  const f = fixture();
  try {
    f.git('-C', f.work, 'remote', 'add', 'upstream', `file://${join(f.root, 'origin.git')}`);
    f.git('-C', f.work, 'fetch', '--depth=1', 'upstream', '+refs/heads/main:refs/remotes/upstream/main');
    f.calls.length = 0;
    const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'upstream/main', seat: null, body: '' }, f.run);
    expect(verdict.status).toBe('allow');
    expect(f.calls.filter(call => call.includes('--deepen=200'))).toEqual([['git', '-C', f.work, 'fetch', '--deepen=200', 'upstream', 'main']]);
    expect(f.calls.some(call => call.includes('upstream/main...HEAD'))).toBe(true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a fetch error carrying a credentialed URL is redacted in the refusal and its log', () => {
  const f = fixture();
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    const stderr = `warning: x\nfatal: unable to access 'https://x-access-token:${secret}@github.com/o/r.git/': The requested URL returned error: 403\n`;
    const run: CmdRunner = (cmd, args, opts) => args.includes('--deepen=200') ? { ok: false, out: '', err: stderr } : f.run(cmd, args, opts);
    const verdict = defaultPrCreateGuard({ cwd: f.work, base: 'main', seat: null, body: '' }, run);
    const detail = verdict.reasons[0]?.detail ?? '';
    expect(verdict.reasons[0]?.code).toBe('candidate-unknown');
    expect(detail).toContain('unable to access');
    expect(detail).not.toContain(secret);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  } finally { log.mockRestore(); rmSync(f.root, { recursive: true, force: true }); }
});

test('a local slash branch beside a same-named remote deepens origin <branch>, as git resolves the name', () => {
  for (const local of [true, false]) {
    const calls: string[][] = [];
    const run: CmdRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      const last = args[args.length - 1];
      if (args.includes('--verify')) return { ok: last === 'refs/remotes/feature/foo' || (local && last === 'refs/heads/feature/foo'), out: '' };
      if (args.includes('--is-shallow-repository')) return { ok: true, out: 'true\n' };
      if (args.includes('--name-only')) return { ok: false, out: '', err: 'fatal: feature/foo...HEAD: no merge base' };
      return { ok: false, out: '' };
    };
    defaultPrCreateGuard({ cwd: '/unused', base: 'feature/foo', seat: null, body: '' }, run);
    expect(calls.filter(call => call.includes('--deepen=200')).map(call => call.slice(5))).toEqual([local ? ['origin', 'feature/foo'] : ['feature', 'foo']]);
  }
});
