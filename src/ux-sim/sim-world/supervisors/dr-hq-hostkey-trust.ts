// Partial evidence: the lease SSH door refuses unknown keys even with permissive local SSH configuration.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSshRunner } from '../../../hq/lease.js';
import { verifyStandbySwitchHostKeyTrust } from './promise-kept-dr-hq-hostkey-trust.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-HQ-HOSTKEY-TRUST',
  title: 'HQ lease SSH requires strict host key checking and standby switch distributes signed host keys',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'hostkey-'));
    const path = process.env.PATH;
    try {
      // Fake the network boundary: an unknown host key fails only with the strict SSH option.
      writeFileSync(join(dir, 'ssh'), `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = StrictHostKeyChecking=yes ] && exit 255; done\nexit 0\n`);
      chmodSync(join(dir, 'ssh'), 0o755);
      process.env.PATH = `${dir}:${path}`;
      const status = defaultSshRunner('unknown-standby', 'true').status;
      if (status !== 255) return { ok: false, reason: 'unknown host key accepted', diff: `expected 255, observed ${status}` };
    } finally {
      process.env.PATH = path;
      rmSync(dir, { recursive: true, force: true });
    }
    return verifyStandbySwitchHostKeyTrust(ctx);
  },
}];
