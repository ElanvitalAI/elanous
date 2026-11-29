import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

test('origin probe uses configured origin with and without insteadOf', () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-raw-origin-'));
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: join(root, 'config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'global-config') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'remote.origin.url', 'https://github.com/example/project.git');
    const pack = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/rail-canary.yaml'), 'utf8'));
    const probe = pack.probes.find((p: { id: string }) => p.id === 'origin-slug');
    const argv = (probe.read.cmd as string[]).map(arg => arg === '{hqRepo}' ? root : arg);
    const read = () => execFileSync(argv[0], argv.slice(1), { cwd: root, env, encoding: 'utf8' }).trim();
    expect(read()).toBe('https://github.com/example/project.git');
    git('config', 'url.file:///tmp/example-mirror/.insteadOf', 'https://github.com/');
    expect(git('remote', 'get-url', 'origin')).toBe('file:///tmp/example-mirror/example/project.git');
    expect(read()).toBe('https://github.com/example/project.git');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
