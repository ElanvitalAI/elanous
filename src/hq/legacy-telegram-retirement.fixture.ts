import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reconcileHqLeaseServices, sshServiceController } from './transfer.js';

/** Exercise the production Linux command with an isolated systemd-user double. */
export function testSystemUnitRetirement(): void {
  test('retirement is user-scoped across login and fails closed on either query error', () => {
    for (const mode of ['inactive', 'active', 'initial-error', 'recheck-error'] as const) {
      const root = mkdtempSync(join(tmpdir(), 'legacy-telegram-system-unit-'));
      try {
        writeFileSync(join(root, 'global-enabled'), 'enabled');
        if (mode === 'active') writeFileSync(join(root, 'active'), 'active');
        writeFileSync(join(root, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
        writeFileSync(join(root, 'systemctl'), `#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_ROOT/calls"
[ "$1" = --user ] || exit 91
case "$2" in
  is-enabled)
    if [ ! -f "$TEST_ROOT/queried" ]; then
      touch "$TEST_ROOT/queried"
      if [ "$TEST_MODE" = initial-error ]; then echo 'D-Bus unavailable' >&2; exit 1; fi
    elif [ "$TEST_MODE" = recheck-error ]; then echo 'D-Bus unavailable' >&2; exit 1; fi
    if [ -f "$TEST_ROOT/masked" ]; then echo masked; exit 1; fi
    echo enabled; exit 0 ;;
  mask) touch "$TEST_ROOT/masked"; rm -f "$TEST_ROOT/active" ;;
  *) exit 92 ;;
esac
`, { mode: 0o755 });
        const controller = sshServiceController((_host, command) => {
          const r = spawnSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, HOME: root, PATH: `${root}:/usr/bin:/bin`, TEST_ROOT: root, TEST_MODE: mode } });
          return { status: r.status, stdout: r.stdout, stderr: r.stderr };
        });
        const starts: string[] = [];
        const result = reconcileHqLeaseServices({
          host: 'hq', hostNames: ['hq'], now: 100,
          lease: { holder: 'hq', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60 },
          controller: { ...controller, isLoaded: () => false, bootstrap: (_h, label) => { starts.push(label); return { ok: true, detail: '' }; } },
        });
        const succeeds = mode === 'active' || mode === 'inactive';
        expect(result.ok).toBe(succeeds);
        if (succeeds) {
          // The global enablement remains for another user; a new manager honors this user's persistent mask.
          expect(existsSync(join(root, 'global-enabled'))).toBe(true);
          if (existsSync(join(root, 'global-enabled')) && !existsSync(join(root, 'masked'))) writeFileSync(join(root, 'active'), 'restarted');
          expect(existsSync(join(root, 'active'))).toBe(false);
          expect(existsSync(join(root, 'masked'))).toBe(true);
          expect(readFileSync(join(root, 'calls'), 'utf8')).toContain('--user mask --now ai.elanous.tg-op-bot.service');
        } else {
          expect(starts).toEqual([]);
        }
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('controller without retirement cannot start product even when legacy is stopped but enabled at login', () => {
    const legacy = { enabled: true, running: false };
    const starts: string[] = [];
    const result = reconcileHqLeaseServices({
      host: 'hq', hostNames: ['hq'], now: 100,
      lease: { holder: 'hq', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60 },
      controller: {
        isLoaded: (_h, label) => label === 'ai.elanous.tg-op-bot' && legacy.running,
        bootstrap: (_h, label) => { starts.push(label); return { ok: true, detail: '' }; },
        bootout: () => ({ ok: true, detail: '' }),
      },
    });
    expect(result.ok).toBe(false);
    expect(starts).toEqual([]);
    legacy.running = legacy.enabled; // A new user manager starts enabled units at login.
    expect(legacy.running).toBe(true);
  });
}
