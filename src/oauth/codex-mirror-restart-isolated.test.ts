import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('required mirror fails closed then restarted children select updated account access', () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-restart-'));
  const mirror = join(root, 'mirror.json');
  const modulePath = join(import.meta.dir, 'codex-owner-mirror.ts');
  const script = `
    import { readCodexOwnerAccessMirror } from ${JSON.stringify(modulePath)};
    const account = process.env.FIXTURE_ACCOUNT;
    try {
      const result = readCodexOwnerAccessMirror('openai-codex:' + account, { path: process.env.FIXTURE_MIRROR });
      console.log(result.tokens.accessToken);
    } catch (e) { console.error(e.message); process.exit(3); }
  `;
  const run = (account: string) => Bun.spawnSync([process.execPath, '-e', script], {
    cwd: root, env: { PATH: process.env.PATH, HOME: root, NODE_ENV: 'production', FIXTURE_MIRROR: mirror, FIXTURE_ACCOUNT: account },
    stdout: 'pipe', stderr: 'pipe',
  });
  const writeMirror = (generation: string) => writeFileSync(mirror, JSON.stringify({ providers: Object.fromEntries(
    ['team', 'third'].map(account => [`openai-codex:${account}`, { authMode: 'chatgpt', tokens: {
      accessToken: `fixture-${generation}-${account}`, refreshToken: '', refresh_token: '', expiresAt: Date.now() + 3600_000,
    } }]),
  ) }));
  try {
    mkdirSync(root, { recursive: true });
    const missing = run('team');
    expect(missing.exitCode).toBe(3);
    expect(missing.stderr.toString()).toContain('reason=missing-file');
    writeMirror('old');
    expect(run('team').stdout.toString().trim()).toBe('fixture-old-team');
    writeMirror('new');
    const team = run('team'); const third = run('third');
    expect(team.exitCode).toBe(0);
    expect(third.exitCode).toBe(0);
    expect(team.stdout.toString().trim()).toBe('fixture-new-team');
    expect(third.stdout.toString().trim()).toBe('fixture-new-third');
    const unknown = run('unknown');
    expect(unknown.exitCode).toBe(3);
    expect(unknown.stderr.toString()).toContain('reason=no-access');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
