import { strictEqual, throws } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createDynamicAppPublisher } from '../../../nexus/apps/dynamic-app-publish.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'DYNAMIC-APP-PRIVATE-DIR-REALPATH';
const { fixture } = parse(readFileSync(new URL(
  '../../worlds/packs/nexus/dynamic-app-private-dir-realpath.yaml', import.meta.url,
), 'utf8')) as { fixture: { source_head: string; approval_expires_at: string; now: string } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Nexus starts the dynamic app publisher through a symlink and rejects a later path swap',
  async run(ctx) {
    const root = realpathSync(ctx.universeRoot);
    const physical = join(root, 'state');
    const alias = join(root, 'state-link');
    for (const name of ['apps', 'sources', 'seals', 'runtime']) {
      mkdirSync(join(physical, name), { recursive: true, mode: 0o700 });
    }
    symlinkSync(physical, alias, 'junction');
    const { appHost } = loadNexusAppHost(join(physical, 'apps'));
    try {
      const owner = { memberId: 'member-a', userSlug: 'test-slot' };
      const publisher = createDynamicAppPublisher({
        sourceRoot: join(alias, 'sources'), sealRoot: join(alias, 'seals'),
        runtimeRoot: join(alias, 'runtime'), appHost, approveArtifact: () => false,
        testMemberId: owner.memberId, testHandle: owner.userSlug,
        testApprovalExpiresAt: fixture.approval_expires_at,
        issuerSourceHead: fixture.source_head, now: () => Date.parse(fixture.now),
      });
      try {
        const memberHash = createHash('sha256').update(owner.memberId).digest('hex');
        const runDir = join(physical, 'sources', memberHash, 'run-a');
        const reservation = publisher.reserve(owner, 'run-a', 'demo-app');
        strictEqual(dirname(reservation.sourceRoot), runDir);
        const claim = JSON.parse(readFileSync(join(runDir, 'demo-app.claim.json'), 'utf8'));
        strictEqual(claim.root, reservation.sourceRoot);
        ctx.recorder.event('publisher-started', { canonicalClaim: true });

        const moved = join(root, 'moved');
        renameSync(runDir, moved);
        symlinkSync(moved, runDir, 'junction');
        throws(() => publisher.reserve(owner, 'run-a', 'second-app'), /dynamic app publish refused/);
        strictEqual(existsSync(join(moved, 'second-app.claim.json')), false);
        ctx.recorder.event('publisher-refused-path-swap', { refused: true });
        ctx.recorder.event('done-when', { cell, pass: true });
        return { ok: true };
      } finally {
        await publisher.close();
      }
    } finally {
      await appHost.close();
    }
  },
}];
