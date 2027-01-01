// Partial evidence: a delayed approval cannot outlive its question.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDynamicAppPublisher, createDynamicAppPublishRoute } from '../../../nexus/apps/dynamic-app-publish.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PHONE-PUBLISH-UNDO-REST-OPEN', title: 'Late deployment approvals cannot block a new question',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'phone-approval');
    for (const name of ['apps', 'sources', 'seals', 'runtime']) mkdirSync(join(root, name), { recursive: true, mode: 0o700 });
    const { appHost } = loadNexusAppHost(join(root, 'apps'), undefined, { key: 'c'.repeat(64), dir: join(root, 'sessions') });
    let count = 0;
    const ids = ['8f195ad4-a4e2-4b31-a7bc-155602760279', '7a02f763-b20d-471a-a34c-37b62ec48692'];
    let release!: () => void;
    let entered!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const polling = new Promise<void>(resolve => { entered = resolve; });
    const publisher = createDynamicAppPublisher({ sourceRoot: join(root, 'sources'), sealRoot: join(root, 'seals'), runtimeRoot: join(root, 'runtime'), appHost,
      testMemberId: 'member-a', testHandle: 'test-slot', testApprovalExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      issuerSourceHead: 'a'.repeat(40), relayKeyId: '14bcb6e5-1338-4253-a746-e520595d5604', approveArtifact: () => true,
      deploymentApprovals: {
        start: async () => { const id = ids[count++]!; return { approvalId: id, approvalUrl: 'https://api.elanous.ai/v1/members/deployment-approvals/' + id, pendingExpiresAt: new Date(Date.now() + 300).toISOString() }; },
        poll: async binding => { entered(); await wait; return { status: 'approved', expiresAt: binding.expiresAt }; },
      },
    });
    const route = createDynamicAppPublishRoute(publisher, async request => request.headers.get('authorization') === 'Bearer aps_phone' ? { memberId: 'member-a', userSlug: 'test-slot' } : null, undefined, true);
    const call = async (action: string) => {
      const response = await route(new Request('http://localhost/v1/apps/demo-app/dynamic-deployment', { method: 'POST', headers: { authorization: 'Bearer aps_phone', 'content-type': 'application/json' }, body: JSON.stringify({ action, runId: 'run-a' }) }));
      assert.ok(response); return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    try {
      ctx.recorder.event('product', { file: 'src/nexus/apps/dynamic-app-publish.ts', bytes: ctx.readProduct('src/nexus/apps/dynamic-app-publish.ts').length });
      const reserved = await call('reserve'); assert.equal(reserved.status, 200);
      const source = reserved.body.sourceRoot as string;
      mkdirSync(source, { mode: 0o700 }); mkdirSync(join(source, 'backend'), { mode: 0o700 });
      const backend = 'export default { fetch() { return new Response("demo"); } };\n';
      const architecture = '# demo\n';
      const sha = (s: string) => createHash('sha256').update(s).digest('hex');
      writeFileSync(join(source, 'backend/server.ts'), backend, { mode: 0o600 });
      writeFileSync(join(source, 'ARCHITECTURE.md'), architecture, { mode: 0o600 });
      writeFileSync(join(source, 'source-artifact.json'), JSON.stringify({ schemaVersion: 'source-artifact@1', root: source, files: { 'ARCHITECTURE.md': sha(architecture), 'backend/server.ts': sha(backend) }, metadata: { runtime: { startCommand: ['bun', 'backend/server.ts'], healthPath: '/health' } }, executed: false, published: false }), { mode: 0o600 });
      const start = await call('approval-start'); assert.equal(start.status, 200);
      assert.equal(start.body.approvalUrl, 'https://api.elanous.ai/v1/members/deployment-approvals/8f195ad4-a4e2-4b31-a7bc-155602760279');
      const late = call('approval-poll'); await polling;
      await new Promise(resolve => setTimeout(resolve, 400)); release();
      assert.equal((await late).status, 400, 'proof after question expiry must be refused');
      const again = await call('approval-start'); assert.equal(again.status, 200);
      assert.equal(again.body.approvalUrl, 'https://api.elanous.ai/v1/members/deployment-approvals/7a02f763-b20d-471a-a34c-37b62ec48692');
      ctx.recorder.event('late-approval-refused-and-renewed', {});
      return { ok: true };
    } catch (error) { return simWorldFailure(`late approval: ${String(error)}`); }
    finally { release(); await publisher.close(); appHost.close(); }
  },
}];
