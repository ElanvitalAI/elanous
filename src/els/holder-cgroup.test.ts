// ELS-LINUX-RESTART-KEEPS-PANES — the holder leaves the systemd service cgroup (its own scope) only when the server runs
// inside a service and the scope can be made; everywhere else the spawn argv is unchanged.
import { expect, test } from 'bun:test';
import { createHolderScope, serviceUnitOfCgroup, type HolderScopeDeps } from './holder-cgroup.js';

// Literal /proc/self/cgroup bodies as measured (gcp1 · aws2 12-02).
const IN_SERVICE = '0::/user.slice/user-2029727098.slice/user@2029727098.service/app.slice/dev.elanous.els.service\n';
const IN_SESSION = '0::/user.slice/user-1000.slice/session-4745.scope\n';

test('serviceUnitOfCgroup: the service unit name only for a cgroup v2 service path', () => {
  expect(serviceUnitOfCgroup(IN_SERVICE)).toBe('dev.elanous.els.service');
  expect(serviceUnitOfCgroup(IN_SESSION)).toBeUndefined();
  expect(serviceUnitOfCgroup('')).toBeUndefined();
  expect(serviceUnitOfCgroup('12:pids:/user.slice\n1:name=systemd:/x.service\n')).toBeUndefined();
});

function world(over: Partial<HolderScopeDeps> & { probeCode?: number } = {}) {
  const runs: string[][] = [];
  const warns: string[] = [];
  const deps: HolderScopeDeps = {
    platform: 'linux', readCgroup: () => IN_SERVICE,
    run: (argv) => { runs.push([...argv]); return { code: over.probeCode ?? 0, output: over.probeCode ? 'Failed to connect to bus' : '' }; },
    warn: (line) => { warns.push(line); }, suffix: () => 'abcd1234', ...over,
  };
  return { scope: createHolderScope(deps), runs, warns };
}

test('inside a systemd service with a working user manager: each holder gets its own named scope · probed once', () => {
  const { scope, runs, warns } = world();
  expect(scope.prefix('p0bdaeeb9')).toEqual(['systemd-run', '--user', '--scope', '--quiet', '--collect', '--unit=els-holder-p0bdaeeb9-abcd1234', '--']);
  expect(scope.prefix('p15f366a8')).toEqual(['systemd-run', '--user', '--scope', '--quiet', '--collect', '--unit=els-holder-p15f366a8-abcd1234', '--']);
  expect(runs).toEqual([['systemd-run', '--user', '--scope', '--quiet', '--collect', '--', 'true']]);
  expect(warns).toEqual([]);
});

test('a pane id never shapes the unit name beyond [A-Za-z0-9_-]', () => {
  expect(world().scope.prefix('p1;rm -rf /').at(-2)).toBe('--unit=els-holder-p1_rm_-rf__-abcd1234');
});

test('not Linux, or not inside a service (ssh session · tests): unchanged argv, no probe', () => {
  for (const over of [{ platform: 'darwin' as const }, { readCgroup: () => IN_SESSION }, { readCgroup: () => undefined }]) {
    const { scope, runs, warns } = world(over);
    expect(scope.prefix('p0bdaeeb9')).toEqual([]);
    expect(runs).toEqual([]);
    expect(warns).toEqual([]);
  }
});

test('inside a service but the scope cannot be made: unchanged argv and one stderr line naming the unit (not per holder)', () => {
  const { scope, runs, warns } = world({ probeCode: 1 });
  expect(scope.prefix('p0bdaeeb9')).toEqual([]);
  expect(scope.prefix('p15f366a8')).toEqual([]);
  expect(runs.length).toBe(1);
  expect(warns.length).toBe(1);
  expect(warns[0]).toContain('dev.elanous.els.service');
  expect(warns[0]).toContain('KillMode=process');
});
