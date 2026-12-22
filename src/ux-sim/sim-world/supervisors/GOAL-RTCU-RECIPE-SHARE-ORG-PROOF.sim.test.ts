import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { createFakeMemberOidcWorld } from '../../fake-member-oidc-world.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
import site from './fake-issuance.yaml';

const scenes = ['GOAL-RTCU-RECIPE-SHARE-ORG-PROOF', 'RTCU-RECIPE-SHARE-ORG-REVOKED', 'RTCU-RECIPE-SHARE-ORG-STALE'] as const;
for (const scene of scenes) test(`supervisors/${scene}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'recipe-org-'));
  const dbPath = join(root, 'members.sqlite');
  const world = createFakeMemberOidcWorld({ memberDbPath: dbPath });
  const store = world.memberStore;
  const bucket = createEnterpriseBucketApi({ dbPath, memberStore: store });
  const org = store.createOrg({ slug: 'recipe-team', displayName: 'Recipe team', createdBy: 'sim' });
  const origin = new URL(site.steps[0]!.url).origin;
  const actions: string[] = [];
  const members = ['publisher', 'recipient'].map(name => {
    const member = store.register({ sub: name, email: `${name}@example.test`, emailVerified: true, name },
      { consents: { privacy: 'v1', terms: 'v1' } });
    store.addOrgMember({ orgId: org.id, memberId: member.id });
    const slot = store.ensureNativeAppSlotForMember(member.id)!;
    const session = store.issueMemberConnectSession!(member.id, slot.appId);
    const home = join(root, name);
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, 'member-session.json'), JSON.stringify({ nexusUrl: origin, ...session }), { mode: 0o600 });
    return { id: member.id, home, signingKey: randomUUID() };
  });
  // Fixture capacity follows the production recipe payload limit; no quota boundary is under test here.
  bucket.setOrgQuota(org.id, { maxBytes: policy.credential_recipe.share_max_bytes * members.length,
    maxFiles: members.length, maxFileBytes: policy.credential_recipe.share_max_bytes });
  let actor = members[0]!;
  let intercept: ((request: Request) => Promise<Response | undefined>) | undefined;
  const call = async (action: string, extra: string[] = [], ok = true) => {
    const cli = new Command();
    let output = '', status = 0;
    registerBrowserAnnotateCommand(cli, { demo: { root: actor.home, signingKey: actor.signingKey,
      bindings: () => ({ name: 'recipient-only-value' }),
      shareFetch: async request => await intercept?.(request) ?? (await world.membersApi.handle(request))! },
      out: { log: line => { output = line; } }, exit: code => { status = code; } });
    await cli.parseAsync(['browser', 'demo', action, 'portal', ...extra], { from: 'user' });
    expect(status, output).toBe(ok ? 0 : 1);
    return ok ? JSON.parse(output) : output;
  };
  setDesktopBrowserDeps({ readDir: () => [policy.agent.bridge_file],
    readText: () => JSON.stringify({ port: 1, token: 'synthetic-bridge' }),
    fetchImpl: async (url, init) => {
      const action = new URL(url).pathname.split('/').at(-1);
      const args = JSON.parse(String(init.body));
      if (action === 'type') actions.push(`${actor.id}:type:${args.text}`);
      if (action === 'click') actions.push(`${actor.id}:click:${args.selector}`);
      return Response.json({ ok: true, url: origin, webDemoSupported: true, recording: true,
        ...(action === 'state' ? { handoff: { mode: 'returned' } } : {}), observed: [{ verb: 'type', target: 'name' }, { verb: 'click', target: 'preview' }],
        ...(action === 'type' ? { into: args.selector } : {}), ...(action === 'click' ? { clicked: args.selector } : {}) });
    } });
  try {
    await call('record');
    const shared = await call('share', ['--org', org.id]);
    const published = readFileSync(join(actor.home, 'recipes/web/portal.json'), 'utf8');
    actor = members[1]!;
    const recipientFile = join(actor.home, 'recipes/web/portal.json');
    const args = ['--org', org.id, '--digest', shared.digest];
    if (scene.endsWith('REVOKED')) {
      bucket.setOrgMembership({ orgId: org.id, memberId: actor.id, role: 'member', status: 'revoked' });
      await call('import', args, false);
      expect(existsSync(recipientFile)).toBe(false);
      expect(actions).toEqual([]);
      return;
    }
    if (scene.endsWith('STALE')) {
      const wrong = JSON.stringify({ org: org.id, body: JSON.parse(published)[0].body, changed: true });
      expect(createHash('sha256').update(wrong).digest('hex')).not.toBe(shared.digest);
      intercept = async request => request.method === 'GET' ? new Response(wrong) : undefined;
      await call('import', args, false);
      expect(existsSync(recipientFile)).toBe(false);
      intercept = undefined;
    }
    await call('import', args);
    const received = readFileSync(recipientFile, 'utf8');
    expect(JSON.parse(received)[0].sig).not.toBe(JSON.parse(published)[0].sig);
    expect(received).not.toContain('recipient-only-value');
    if (scene.endsWith('STALE')) {
      await call('import', args, false);
      expect(readFileSync(recipientFile, 'utf8')).toBe(received);
      expect(actions).toEqual([]);
    } else {
      expect((await call('repeat')).completed).toBe(2);
      expect(actions).toEqual([`${actor.id}:type:recipient-only-value`, `${actor.id}:click:[data-el="preview"]`]);
      const transfers = bucket.listMeterEntries(org.id);
      expect(transfers.map(row => [row.op, row.memberId])).toContainEqual(['put', members[0]!.id]);
      expect(transfers.map(row => [row.op, row.memberId])).toContainEqual(['get', members[1]!.id]);
    }
  } finally {
    setDesktopBrowserDeps(null);
    bucket.close();
    world.close();
    rmSync(root, { recursive: true, force: true });
  }
});
