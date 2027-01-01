import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

async function probe(root: string): Promise<void> {
  const config = realpathSync(join(root, 'config'));
  const { setElanousConfigDir } = require('../../../elanous-config-dir.js') as typeof import('../../../elanous-config-dir.js');
  setElanousConfigDir(config);
  const relay = require('../../../relay/public-app-auto-registration.js') as typeof import('../../../relay/public-app-auto-registration.js');
  if (process.platform !== 'win32') Object.defineProperty(process, 'platform', { value: 'win32' });
  const serverId = 'a'.repeat(64);
  const ownerId = 'owner-a';
  const file = join(config, 'auto.json');
  const now = Date.now();
  const row = { serverId, ownerId, user: 'alice', app: 'booking', deploymentId: 'dyn-' + randomUUID(),
    grantId: 'grant-a', expiresAt: new Date(now + 3600000).toISOString() };
  const registrar = relay.createRelayAutoAppRegistrar({
    file, domain: 'elanous.app', now: () => now,
    staticPolicy: () => ({ trustedHostKeys: new Map([[serverId, 'x'.repeat(43)]]),
      hostOwnerMemberIds: new Map([[serverId, ownerId]]),
      publicDispatchRoutes: new Map([['alice', { serverId, ownerMemberId: ownerId }]]),
      publicReadableApps: new Set(), publicVisitorWritePolicies: [] }),
    apply: () => {},
  });
  registrar.register(serverId, ownerId, row);
  registrar.register(serverId, ownerId, row);
  assert.deepEqual(relay.loadAutoPublicAppRegistrations(file, now), [row]);
}

if (import.meta.main) {
  await probe(process.argv[2]);
  process.exit(0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-46915-1', title: 'Windows relay registration under the selected config root',
  async run(ctx) {
    const root = ctx.universeRoot;
    const profile = join(root, 'profile');
    const config = join(root, 'config');
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    mkdirSync(config, { recursive: true, mode: 0o700 });
    const canonicalProfile = realpathSync(profile);
    const canonicalConfig = realpathSync(config);
    const child = spawnSync(process.execPath, [import.meta.path, root], {
      encoding: 'utf8', env: { ...process.env, HOME: canonicalProfile, USERPROFILE: canonicalProfile,
        ELANOUS_STATE_DIR: canonicalConfig, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: canonicalConfig },
    });
    assert.equal(child.status, 0, child.stderr || child.error?.message);
    ctx.recorder.event('relay.registration', { outcome: 'selected-config-root' });
    return { ok: true };
  },
}];
