import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { activeHostProtectionFromPolicy, hostDeviceProtectPolicyPath } from '../machine-infra/host-device-protect.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-DEVICE-PROTECT-1',
  title: 'Minih protection is active only within the configured interval',
  async run(ctx) {
    const path = hostDeviceProtectPolicyPath(ctx.universeRoot);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(hostDeviceProtectPolicyPath(), path);

    for (const [host, at, expected] of [
      ['minih', '2026-12-07T23:59:59.999Z', null],
      ['minih', '2026-12-08T00:00:00Z', 'minih'],
      ['minih', '2026-12-08T12:00:00Z', 'minih'],
      ['other', '2026-12-08T12:00:00Z', null],
      ['minih', '2026-12-09T00:00:00Z', null],
      ['minih', '2026-12-09T00:00:00.001Z', null],
    ] as const) {
      const protection = activeHostProtectionFromPolicy(host, new Date(at), path);
      ctx.recorder.event('host-protection', { host, at, protection });
      if ((protection === null ? null : protection.host) !== expected) {
        return simWorldFailure(JSON.stringify({ host, at, expected, protection }), 'Unexpected host protection');
      }
    }
    return { ok: true };
  },
}];
