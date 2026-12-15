// HANDLE-JOOSUNG-PERSONAL-SPACE-1121 scene — the official member journey for handle joosung, end to end over the real handlers:
// signup (fake Google OIDC) → handle claim → HMAC webchat handoff on joosung.<domain> → first reply (fake LLM) →
// member app slot → one-line request through app_build → materialized source → publish approval hold.
// The real app-build graph holds at its publish approval node.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createChildPluginRoutes } from '../../../cli/child-plugin-routes.js';
import { personalSpaceBuildFixture } from './personal-space-build-fixture.js';
import { readGraphRun, type GraphRunState } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';
import { exchange, prompt, type MemberFixture } from './scenarios.js';
// The world's fake-OIDC/webchat device, re-exported (same object) so this shard runs on its own.
export { simWorldDevices } from './scenarios.js';

export const HANDLE_JOOSUNG_PERSONAL_SPACE_SCENE = 'HANDLE-JOOSUNG-PERSONAL-SPACE-1121';
const API = 'https://members.example.test';
const SITE = 'https://app.example.test';
const FIRST_REPLY = '안녕하세요. 첫 웹채팅 답입니다.';
const ONE_LINE = 'Build a to-do list app';
const WEBCHAT_ORIGIN = 'https://joosung.elanous.app';
const PUBLISH_APPROVAL_NODE = 'review-publish';
const APP_URL = 'https://todo--joosung.elanous.app/';
const APP = 'todo';
const ENV = ['ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_SESSION_ROOT'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: HANDLE_JOOSUNG_PERSONAL_SPACE_SCENE,
  title: 'handle joosung: signup → handle → first webchat reply → one-line app → publish awaiting approval (no deploy)',
  devices: ['MEMBER-JOURNEY-FAKE-OIDC-WEBCHAT'],
  async run(ctx) {
    const { makeMember } = ctx.device<{ makeMember: (serving: boolean) => Promise<MemberFixture> }>('MEMBER-JOURNEY-FAKE-OIDC-WEBCHAT');
    const saved = new Map(ENV.map(key => [key, process.env[key]]));
    process.env.ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY = 'fake-personal-space-hmac-key-at-least-32-bytes';
    process.env.ELANOUS_TEST_FAKE_LLM = '1';
    process.env.ELANOUS_LLM_MODE = 'fake';
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = FIRST_REPLY;
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    const fail = (diff: string) => ({ ok: false as const, reason: 'personal space journey mismatch', diff });
    let member: MemberFixture | undefined;
    try {
      member = await makeMember(true);
      const handle = member.world.memberStore.handleForMember(member.memberId);
      const home = await member.home();
      if (handle !== 'joosung' || !home.includes('joosung.elanous.app')) return fail('Personal handle missing from member home');

      // 3. webchat: handoff lands on the personal space origin, the first message gets a reply.
      const handoff = await member.handoff();
      const location = handoff?.headers.get('location') ?? '';
      if (handoff?.status !== 303 || !location || new URL(location).origin !== WEBCHAT_ORIGIN) return fail(`handoff status ${handoff?.status}`);
      const bare = await exchange(member, location);
      const cookie = bare?.headers.getSetCookie().find(v => v.startsWith('__Secure-elanous_webchat_session='))?.split(';', 1)[0] ?? '';
      if (bare?.status !== 303 || !cookie) return fail(`bare exchange status ${bare?.status}`);
      const first = await prompt(member, cookie, ctx.universeRoot, 'Hello');
      const reply = (await first?.text()) ?? '';
      if (first?.status !== 200 || !reply.includes(FIRST_REPLY)) return fail(`first prompt status ${first?.status}`);
      // 4. one-line app: the name goes through the real app-slot API; its public URL must be the personal space app origin.
      const named = await member.world.membersApi.handle(new Request(`${API}/v1/members/app-slot/name`, {
        method: 'POST', headers: { origin: SITE, cookie: member.memberCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ appSlug: APP }),
      }));
      const namedBody = (await named?.json()) as { appSlot?: { appSlug: string; url: string | null } } | undefined;
      if (named?.status !== 200 || namedBody?.appSlot?.appSlug !== APP) return fail(`app-slot name status ${named?.status}: ${JSON.stringify(namedBody)}`);
      if (namedBody.appSlot.url !== APP_URL) return fail(`Unexpected app URL ${namedBody.appSlot.url}`);
      const slot = member.world.memberStore.appSlotForMember(member.memberId)?.appSlug;
      if (slot !== APP) return fail('Verified member app slot missing');

      const buildHost = personalSpaceBuildFixture(ctx.universeRoot, ONE_LINE);
      const routes = createChildPluginRoutes({
        verifiedOwner: { id: member.memberId, appSlug: slot },
        graphDeps: { root: ctx.universeRoot, capabilityProviders: buildHost.capabilityProviders },
        publishApprovalTransport: async () => { throw new Error('Unexpected publish approval request'); },
        requestDecision: async (_prompt, _signal, options) => options?.timeoutMs
          ? { approved: false, reason: 'unavailable' }
          : { approved: true },
      });
      const build = await routes.dispatchPluginTool('app_build', { ask: ONE_LINE });
      if (!build.ok) return fail(`App build refused: ${build.error}`);
      const graph = build.result as GraphRunState;
      if (graph.status !== 'awaiting-approval') {
        const failed = graph.nodes.find(node => !node.ok);
        return fail(`Unexpected app-build status: ${graph.status} at ${failed?.nodeId}: ${failed?.output ?? failed?.reason}`);
      }
      const savedRun = readGraphRun('app-build', graph.runId, ctx.universeRoot);
      if (savedRun.status !== 'awaiting-approval' || savedRun.pending?.nodeId !== PUBLISH_APPROVAL_NODE
        || savedRun.pending.decision || savedRun.path.includes('publish-approval') || buildHost.publishCalls()) return fail('Publish did not stop at the undecided approval');
      if (!buildHost.modelSawRequest()) return fail('One-line request never reached the planning model');
      const frontend = await readFile(join(buildHost.artifactRoot, 'frontend/index.html'), 'utf8');
      if (!frontend.includes('<h1>To-do list</h1>')) return fail('Missing to-do app artifact');
      const architecture = await readFile(join(buildHost.artifactRoot, 'ARCHITECTURE.html'), 'utf8');
      if (!architecture.includes('To-do list')) return fail('Missing rendered architecture after checkpoint reload');
      ctx.recorder.event('personal-space:journey', {
        handle, webChatOrigin: WEBCHAT_ORIGIN, firstReply: true, app: APP, appUrl: APP_URL,
        publish: savedRun.status, deployed: false, runId: graph.runId,
      });
      return { ok: true };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    } finally {
      member?.world.close();
      for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  },
}];
