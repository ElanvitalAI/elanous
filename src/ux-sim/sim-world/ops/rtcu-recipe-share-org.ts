// RTCU-RECIPE-SHARE-ORG — Organization member shares a recipe and a different member replays it
import { Command } from 'commander';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
import { createFakeMemberOidcWorld } from '../../fake-member-oidc-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'RTCU-RECIPE-SHARE-ORG';
const ORIGIN = 'https://issuer.invalid';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Organization member shares a recipe and a different member replays it',
    async run(ctx) {
      const root = join(ctx.universeRoot, `rtcu-recipe-share-org-s${ctx.seed}`);
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const dbPath = join(root, 'members.sqlite');
      const world = createFakeMemberOidcWorld({ memberDbPath: dbPath });
      const store = world.memberStore;
      const bucket = createEnterpriseBucketApi({ dbPath, memberStore: store });
      const org = store.createOrg({ slug: 'recipe-team', displayName: 'Recipe team', createdBy: 'sim' });
      const actions: string[] = [];

      const members = (['publisher', 'recipient', 'revoked'] as const).map(name => {
        const member = store.register(
          { sub: `${name}-${ctx.seed}`, email: `${name}@example.invalid`, emailVerified: true, name },
          { consents: { privacy: 'v1', terms: 'v1' } },
        );
        store.addOrgMember({ orgId: org.id, memberId: member.id });
        const slot = store.ensureNativeAppSlotForMember(member.id)!;
        const session = store.issueMemberConnectSession!(member.id, slot.appId);
        const home = join(root, name);
        mkdirSync(home, { recursive: true, mode: 0o700 });
        writeFileSync(join(home, 'member-session.json'), JSON.stringify({ nexusUrl: ORIGIN, ...session }), { mode: 0o600 });
        return { id: member.id, home, signingKey: randomUUID() };
      });
      const [publisher, recipient, revoked] = members as [typeof members[0], typeof members[0], typeof members[0]];

      bucket.setOrgQuota(org.id, {
        maxBytes: policy.credential_recipe.share_max_bytes * members.length,
        maxFiles: members.length,
        maxFileBytes: policy.credential_recipe.share_max_bytes,
      });

      let actor = publisher;
      let intercept: ((request: Request) => Promise<Response | undefined>) | undefined;
      const call = async (action: string, extra: string[] = []) => {
        const cli = new Command();
        let output = '';
        let status = 0;
        registerBrowserAnnotateCommand(cli, {
          demo: {
            root: actor.home,
            signingKey: actor.signingKey,
            bindings: () => ({ name: 'recipient-only-value' }),
            shareFetch: async request => (await intercept?.(request)) ?? (await world.membersApi.handle(request))!,
          },
          out: { log: line => { output = line; } },
          exit: code => { status = code; },
        });
        await cli.parseAsync(['browser', 'demo', action, 'portal', ...extra], { from: 'user' });
        return { status, output };
      };

      setDesktopBrowserDeps({
        readDir: () => [policy.agent.bridge_file],
        readText: () => JSON.stringify({ port: 1, token: 'synthetic-bridge' }),
        fetchImpl: async (url, init) => {
          const action = new URL(url).pathname.split('/').at(-1);
          const args = JSON.parse(String(init.body));
          if (action === 'type') actions.push(`${actor.id}:type:${args.text}`);
          if (action === 'click') actions.push(`${actor.id}:click:${args.selector}`);
          return Response.json({
            ok: true,
            url: ORIGIN,
            webDemoSupported: true,
            recording: true,
            ...(action === 'state' ? { handoff: { mode: 'returned' } } : {}),
            observed: [{ verb: 'type', target: 'name' }, { verb: 'click', target: 'preview' }],
            ...(action === 'type' ? { into: args.selector } : {}),
            ...(action === 'click' ? { clicked: args.selector } : {}),
          });
        },
      });

      try {
        // 1. Publisher records and shares a recipe to the organization
        const rec = await call('record');
        if (rec.status !== 0) return simWorldFailure('record failed', rec.output);
        const shareRes = await call('share', ['--org', org.id]);
        if (shareRes.status !== 0) return simWorldFailure('share failed', shareRes.output);
        const shared = JSON.parse(shareRes.output) as { digest: string };
        const published = readFileSync(join(publisher.home, 'recipes/web/portal.json'), 'utf8');

        // 2. Revoked member cannot import
        bucket.setOrgMembership({ orgId: org.id, memberId: revoked.id, role: 'member', status: 'revoked' });
        actor = revoked;
        const revokedRes = await call('import', ['--org', org.id, '--digest', shared.digest]);
        if (revokedRes.status !== 1 || existsSync(join(revoked.home, 'recipes/web/portal.json'))) {
          return simWorldFailure('revoked member import was not refused', revokedRes.output);
        }

        // 3. Tampered artifact bytes fail digest verification
        actor = recipient;
        const wrong = JSON.stringify({ org: org.id, body: JSON.parse(published)[0].body, changed: true });
        if (createHash('sha256').update(wrong).digest('hex') === shared.digest) {
          return simWorldFailure('tampered digest unexpectedly matched', shared.digest);
        }
        intercept = async request => (request.method === 'GET' ? new Response(wrong) : undefined);
        const tamperedRes = await call('import', ['--org', org.id, '--digest', shared.digest]);
        const recipientFile = join(recipient.home, 'recipes/web/portal.json');
        if (tamperedRes.status !== 1 || existsSync(recipientFile)) {
          return simWorldFailure('tampered artifact was not refused', tamperedRes.output);
        }
        intercept = undefined;

        // 4. Recipient imports with their own local signing key and replays
        const importRes = await call('import', ['--org', org.id, '--digest', shared.digest]);
        if (importRes.status !== 0) return simWorldFailure('recipient import failed', importRes.output);
        const received = readFileSync(recipientFile, 'utf8');
        if (JSON.parse(received)[0].sig === JSON.parse(published)[0].sig) {
          return simWorldFailure('recipient signature matched publisher signature', 'expected distinct local sig');
        }
        if (received.includes('recipient-only-value')) {
          return simWorldFailure('local field values leaked into imported recipe', received);
        }

        const repeatRes = await call('repeat');
        if (repeatRes.status !== 0) return simWorldFailure('recipient replay failed', repeatRes.output);
        const replayed = JSON.parse(repeatRes.output) as { completed: number };
        const expectedActions = [`${recipient.id}:type:recipient-only-value`, `${recipient.id}:click:[data-el="preview"]`];
        const transfers = bucket.listMeterEntries(org.id).map(row => `${row.op}:${row.memberId}`);

        const ok =
          /^[a-f0-9]{64}$/.test(shared.digest) &&
          replayed.completed === 2 &&
          JSON.stringify(actions) === JSON.stringify(expectedActions) &&
          transfers.includes(`put:${publisher.id}`) &&
          transfers.includes(`get:${recipient.id}`);

        ctx.recorder.event('rtcu.recipe_share_org', {
          cell: CELL,
          sharedDigest: shared.digest,
          replayedCompleted: replayed.completed,
          actionsCount: actions.length,
          transfers,
          ok,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 2,
          completed: ok ? 2 : 0,
          hints: 0,
          calls: 0,
          costUsd: 0,
        });

        if (!ok) {
          return simWorldFailure('done-when literal check failed', JSON.stringify({ replayed, actions, transfers }));
        }
        return { ok: true };
      } finally {
        setDesktopBrowserDeps(null);
        bucket.close();
        world.close();
      }
    },
  },
];
