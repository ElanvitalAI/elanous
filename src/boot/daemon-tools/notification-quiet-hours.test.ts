import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { inQuietHours } from '../../domains/outbound-alert.js';
import { notificationQuietHours } from './notification-quiet-hours.js';
import { toolSurface } from './index.js';

test('notification quiet hours persist, affect delivery, and reject invalid input without leaking it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quiet-chat-'));
  setElanousConfigDir(root);
  try {
    const surface = toolSurface('chat');
    expect(surface.specs.some(spec => spec.name === 'NotificationQuietHours')).toBe(true);
    const ctx = { cwd: root, signal: new AbortController().signal };
    expect(await surface.dispatch('NotificationQuietHours', { action: 'set', value: 'off' }, ctx)).toEqual({ output: 'Notification quiet hours set to off (Korean time).' });
    expect(inQuietHours(new Date('2026-01-01T16:00:00Z'))).toBe(false);
    const before = readFileSync(join(root, 'config.json'), 'utf8');
    notificationQuietHours({ action: 'set', value: 'off' });
    expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe(before);
    expect(notificationQuietHours({ action: 'read' })).toEqual({ output: 'Notification quiet hours: off (Korean time).' });
    for (const value of ['', '00:00-00:00', '24:00-06:30', 'unknown', 'secret-code']) {
      expect(notificationQuietHours({ action: 'set', value }).output).not.toContain(value || 'secret-code');
      expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe(before);
    }
    expect(await surface.dispatch('NotificationQuietHours', { action: 'set', value: '22:00-06:30' }, { ...ctx, appDeploymentSession: 'member' })).toEqual({ output: 'Notification settings require an owner session.' });
    expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe(before);
    notificationQuietHours({ action: 'set', value: '22:00-06:30' });
    expect(inQuietHours(new Date('2026-01-01T13:00:00Z'))).toBe(true);
    expect(inQuietHours(new Date('2026-01-01T21:30:00Z'))).toBe(false);
    writeFileSync(join(root, 'config.json'), '{broken');
    expect(() => notificationQuietHours({ action: 'read' })).toThrow();
    expect(() => notificationQuietHours({ action: 'set', value: 'off' })).toThrow();
    expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe('{broken');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
