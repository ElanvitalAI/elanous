import { describe, expect, mock, test } from 'bun:test';
import policy from '../../graphs/policies/browser-companion.yaml';
import { renderLaunchdService, renderSystemdService, renderWindowsService, serviceIdentity } from './hub-service.js';

describe('companion service definitions', () => {
  test('launchd uses policy identity, restart delay, and escaped argv and log paths', () => {
    const plist = renderLaunchdService('/path with spaces/eln', ['work', 'browser', 'companion', 'serve', 'a&<b'], '/tmp/a&b.log');
    expect(serviceIdentity().name).toBe(policy.service.name);
    expect(plist).toContain(`<integer>${policy.service.restart_delay_seconds}</integer>`);
    expect(plist).toContain('<key>KeepAlive</key><true/>');
    expect(plist).toContain('<string>/path with spaces/eln</string>');
    expect(plist).toContain('<string>a&amp;&lt;b</string>');
    expect(plist).toContain('/tmp/a&amp;b.log');
  });
  test('systemd quotes each argument and escapes specifiers, with persistent restart', () => {
    const unit = renderSystemdService('/path with spaces/eln', ['work', 'x%y', 'a"b']);
    expect(unit).toContain('ExecStart="/path with spaces/eln" "work" "x%%y" "a\\"b"');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain(`RestartSec=${policy.service.restart_delay_seconds}`);
    expect(unit).toContain('WantedBy=default.target');
  });
  test('windows task is per-user, logon-started, and restarts on failure after the policy delay', () => {
    const task = renderWindowsService('/path with spaces/eln', ['work', 'browser', 'companion', 'serve', 'a&<b']);
    expect(task).toContain('<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">');
    expect(task).toContain(`<URI>\\${policy.service.name}</URI>`);
    expect(task).toContain('<LogonTrigger>');
    expect(task).toContain('<Command>/path with spaces/eln</Command>');
    expect(task).toContain('<Arguments>work browser companion serve a&amp;&lt;b</Arguments>');
    // Windows refuses anything under a minute, and the policy asks for a few seconds.
    expect(Number(/<Interval>PT(\d+)S<\/Interval>/.exec(task)?.[1])).toBe(Math.max(60, policy.service.restart_delay_seconds));
    expect(task).toContain('Context="LeastPrivilege"');
  });
});

describe('controlHubService platform registration (mocked seams)', () => {
  const writes: { path: string; body: string }[] = [];
  const runs: string[][] = [];
  mock.module('node:fs', () => ({
    mkdirSync: (path: string) => writes.push({ path: `${path} (mkdir)`, body: '' }),
    writeFileSync: (path: string, body: string | Buffer) => {
      // Task Scheduler reads UTF-16LE with a byte order mark; a plain string would be written as UTF-8 and refused.
      if (path.endsWith('.task.xml')) expect([...(body as Buffer).subarray(0, 2)]).toEqual([0xff, 0xfe]);
      return writes.push({ path, body: typeof body === 'string' ? body : body.toString('utf16le') });
    },
    unlinkSync: (path: string) => writes.push({ path: `${path} (unlink)`, body: '' }),
  }));
  mock.module('node:child_process', () => ({
    spawnSync: (command: string, args: string[]) => { runs.push([command, ...args]); return { status: 0, stdout: '', stderr: '' }; },
  }));
  mock.module('node:os', () => ({
    homedir: () => '/home/user',
  }));
  mock.module('../instance/resolve.js', () => ({
    effectiveStateRoot: () => '/home/user/.elanous',
  }));

  test('win32 installs the Task Scheduler XML and schtasks /Create; unsupported platforms are refused', async () => {
    const hub = await import('./hub-service.js');
    const message = hub.controlHubService('install', 'C:\\Users\\홍길동\\eln.cmd', ['work', 'browser', 'companion', 'serve'], 'win32', '/home/user');
    expect(message).toContain('installed');
    const xml = writes.find((w) => w.path.endsWith('.task.xml'));
    expect(xml).toBeTruthy();
    expect(xml!.body).toContain('<Command>C:\\Users\\홍길동\\eln.cmd</Command>');
    expect(xml!.body).toContain(`<URI>\\${policy.service.name}</URI>`);
    expect(runs.some((r) => r[0] === 'schtasks' && r.includes('/Create') && r.includes(policy.service.name))).toBe(true);
    expect(() => hub.controlHubService('install', '/path/eln', ['work'], 'sunos', '/home/user')).toThrow('not yet supported on sunos');
  });
});
