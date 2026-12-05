import { describe, expect, test } from 'bun:test';
import policy from '../../graphs/policies/browser-companion.yaml';
import { renderLaunchdService, renderSystemdService, serviceIdentity } from './hub-service.js';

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
});
