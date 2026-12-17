// WORKFLOW-CANVAS Part II §20. Real stores and graph runners, synthetic outside services.
// Room reads supply the receipts. A missing stream stops its journey before a receipt is emitted.
import { strict as assert } from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { cronMatches } from '../../../domains/cron-match.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT } from '../../../graph-runner/capability-providers/notify.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { nextRuns } from '../../../domains/next-runs.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { VAULT_KEK_BYTES } from '../../../nexus/config/secrets/vault/envelope.js';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair, decryptMemberBackup } from '../../../nexus/members/cloud-backup-e2e.js';
import { encryptApprovedDeviceBackup } from '../../../nexus/members/cloud-secret-vault.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import { createMemberDeviceStore } from '../../../nexus/members/member-devices.js';
import { createRoomLedger, type RoomPrincipal, type RoomResult, type RoomSpace } from '../../../rooms/room-ledger.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from '../../fake-member-oidc-world.js';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import { runOneLineToLink } from '../design/design-one-line-to-link.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Policy = {
  clock: string;
  devicesMax: number;
  apps: { popup: string; followUp: string };
  rooms: Record<'agent' | 'event' | 'company' | 'morning', string>;
  browser: { references: { url: string; title: string; text: string }[]; feed: string; newLogin: string; profile: string; asideProfile: string };
  vault: { provider: string; host: string; imageSlot: string; passwordSlot: string };
  company: Record<'slug' | 'name' | 'origin' | 'appOrigin' | 'signupPath' | 'codePath' | 'bucketPath' |
    'templatePath' | 'email' | 'adminEmail' | 'consent' | 'cron' | 'zone' | 'expectedNext', string> &
    { occurrences: number; maxBytes: number; maxFiles: number };
  grant: Omit<Parameters<GrantStore['createGrant']>[0], 'expiresAt'> & { ttlSeconds: number; seats: number; job: string; holdMicros: number; costMicros: number; elapsedSeconds: number };
  morning: { cron: string; graphFile: string; graph: unknown };
  text: Record<'popup' | 'summary' | 'followUp' | 'pick' | 'approve' | 'save', string>;
};

const policy = parse(readFileSync(new URL('../../../../graphs/policies/cross-journey-sim-abc.yaml', import.meta.url), 'utf8')) as Policy;
const now = () => new Date(policy.clock);
const fingerprint = (key: Uint8Array) => createHash('sha256').update(key).digest('hex');

function unwrap<T>(result: RoomResult<T>): T {
  if (!result.ok) throw new Error(`Rooms: ${result.message}`);
  return result.value;
}

function roomDevice(root: string, member: string, space: RoomSpace, title: string) {
  const human: RoomPrincipal = { kind: 'human', address: `human:${member}`, spaces: [space] };
  const agent: RoomPrincipal = { kind: 'agent', address: policy.rooms.agent };
  const ledger = createRoomLedger({ dir: root, policy: readRoomsPolicy(), now: () => now().getTime() });
  const { id } = unwrap(ledger.createRoom(human, { space, title }));
  unwrap(ledger.invite(human, id, agent.address));
  return {
    say(body: string, replyTo?: string) {
      return unwrap(ledger.post(human, id, { body, to: [agent.address], replyTo }));
    },
    show(body: string) { return unwrap(ledger.post(agent, id, { body })).message; },
    choose(body: string, options: { key: string; label: string }[], key: string) {
      const card = unwrap(ledger.post(agent, id, { body, card: { options } })).message;
      return unwrap(ledger.answerCard(human, id, card.id, key)).answer.choice;
    },
    read(messageId: string) {
      const message = unwrap(ledger.read(human, id)).messages.find(message => message.id === messageId);
      assert.ok(message, 'Rooms did not show the result');
      return message.body;
    },
    close: ledger.dispose,
  };
}

function vaultDevice(vaultDir: string) {
  const key = randomBytes(VAULT_KEK_BYTES);
  return createVaultStore({ vaultDir, now, writeAllowed: () => true, emit: () => {},
    kek: { get: async () => key, getOrCreate: async () => ({ kek: key, created: false }) } });
}

async function saveValue(vault: ReturnType<typeof vaultDevice>, id: string, value: string, host = policy.vault.host) {
  await vault.upsertMeta({ id, kind: 'static', provider: policy.vault.provider, ownerHost: host, allowedHosts: [host] });
  await vault.putValue(id, value);
}

export async function runPopupJourney(root: string, seed: number, ask: string, {
  browser = profileSitesWorld(root), slug = policy.apps.popup,
} = {}) {
  const member = `member-${seed}`;
  const room = roomDevice(root, member, `personal:${member}`, policy.rooms.event);
  try {
    const request = room.say(ask);
    assert.ok(request.route.includes(policy.rooms.agent), 'Rooms did not route the event request');
    const references: string[] = [];
    for (const { url, title, text } of policy.browser.references) {
      browser.publicPages.set(url, { title, text });
      const visit = await browser.contract.act({ action: 'open', body: 'desktop', args: { url } });
      if (!visit.ok || typeof visit.output !== 'string' || visit.title !== title) {
        return { ok: false, reason: 'missing stream: browser' } as const;
      }
      references.push(`${visit.title}: ${visit.output}`);
    }
    const vault = vaultDevice(root);
    const credential = randomBytes(VAULT_KEK_BYTES).toString('hex');
    await saveValue(vault, policy.vault.imageSlot, credential);
    // The synthetic generator accepts an opaque credential at its boundary. It is never a graph input.
    let visible: string | undefined;
    const design = await runOneLineToLink({
      root, seed, appSlug: `${slug}-${seed}`, ask: `${room.read(request.message.id)} · ${references.join(' · ')}`,
      authorizeGenerator: async () => {
        assert.ok(await vault.getValue(policy.vault.imageSlot) === credential, 'Vault image credential unavailable');
        await vault.touch(policy.vault.imageSlot);
      },
      pickInRoom: comparison => {
        assert.ok(comparison.includes('A안') && comparison.includes('B안'), 'design comparison unavailable');
        return room.choose(comparison, [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], 'a') === 'a' ? 'A' : 'B';
      },
      showPublished: notice => { visible = room.read(room.show(notice).id); },
      approveInRoom: preview => {
        assert.ok(preview.includes('https://'), 'app preview unavailable');
        return room.choose(preview, [{ key: 'approve', label: policy.text.approve }, { key: 'reject', label: '다시 만들기' }], 'approve') === 'approve'
          ? 'approved' : 'rejected';
      },
    });
    const link = design.links.at(-1);
    assert.ok(design.weave.status === 'done' && design.picked === 'A' && link && design.live, 'app publish did not promote the selected design');
    assert.ok(typeof visible === 'string' && visible.includes(link), 'Rooms did not show the promoted link');
    return { ok: true, link, visible } as const;
  } finally {
    room.close();
  }
}

async function companyJourney(root: string) {
  const cfg = policy.company;
  const world = createFakeMemberOidcWorld({ now: () => now().getTime(),
    identity: { sub: 'student', email: cfg.email, emailVerified: true, name: 'Student' } });
  const store = world.memberStore;
  const bucket = createEnterpriseBucketApi({
    dbPath: join(root, 'company.sqlite'), memberStore: store, now,
    membershipPort: { membershipForMember(memberId, orgId) {
      const membership = store.listOrgsForMember(memberId).find(entry => entry.orgId === orgId);
      return membership ? { memberId, orgId, role: membership.role, status: 'active' } : null;
    } },
  });
  const grants = new GrantStore(':memory:', now);
  try {
    const { ttlSeconds, ...grantPolicy } = policy.grant;
    const expiresAt = new Date(now().getTime() + ttlSeconds * 1000).toISOString();
    const grant = grants.createGrant({ ...grantPolicy, expiresAt });
    const exercise = grants.redeem(grants.share(grant.id, policy.grant.seats, null).code, 'class-laptop', 'Student');
    assert.ok(exercise.ok, 'class grant could not be redeemed');

    const consents = { privacy: cfg.consent, terms: cfg.consent };
    const start = await world.membersApi.handle(new Request(new URL(cfg.signupPath, cfg.origin), {
      method: 'POST', headers: { origin: cfg.appOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ consents }),
    }));
    assert.ok(start?.ok, 'personal signup did not start');
    const { authorizationUrl } = await start.json() as { authorizationUrl: string };
    const auth = world.googleWorld.authorize(authorizationUrl);
    const callbackUrl = new URL(FAKE_MEMBER_OIDC_REDIRECT_URI);
    callbackUrl.search = new URLSearchParams({ code: auth.code, state: auth.state }).toString();
    const callback = await world.membersApi.handle(new Request(callbackUrl, { headers: { cookie: start.headers.get('set-cookie')!.split(';')[0]! } }));
    const cookie = callback?.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie, 'personal signup did not finish');
    const personal = await world.membersApi.handle(new Request(new URL(cfg.signupPath, cfg.origin), { headers: { cookie, origin: cfg.appOrigin } }));
    assert.ok(personal?.ok, 'personal workspace unavailable');
    const { member } = await personal.json() as { member: { id: string } };

    const next = nextRuns(cfg.cron, now(), cfg.occurrences, { timeZone: cfg.zone }).at(0);
    assert.equal(next, cfg.expectedNext, 'the class flow was not scheduled for next Monday');
    const template = { name: policy.grant.label, schedule: cfg.cron, next, graph: policy.morning.graph };
    const admin = store.register({ sub: 'coordinator', email: cfg.adminEmail, emailVerified: true, name: 'Coordinator' }, { consents });
    const org = store.createOrg({ slug: cfg.slug, displayName: cfg.name, createdBy: admin.id });
    store.addOrgMember({ orgId: org.id, memberId: admin.id, role: 'org-admin' });
    bucket.setOrgQuota(org.id, { maxBytes: cfg.maxBytes, maxFiles: cfg.maxFiles, maxFileBytes: cfg.maxBytes });
    const orgCode = store.issueOrgSignupCode({ orgId: org.id }).code;
    const joinReply = await world.membersApi.handle(new Request(new URL(cfg.codePath, cfg.origin), {
      method: 'POST', headers: { cookie, origin: cfg.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: orgCode, consentAdminVisibility: true }),
    }));
    assert.ok(joinReply?.ok, 'company invite did not join the personal account');
    const membership = store.listOrgsForMember(member.id).find(entry => entry.orgId === org.id);
    assert.equal(membership?.role, 'member');

    const asset = new URL(`${cfg.bucketPath}/${org.id}/bucket/${cfg.templatePath}`, cfg.origin);
    const published = await bucket.handle(new Request(asset, { method: 'PUT', headers: { cookie }, body: JSON.stringify(template) }));
    assert.ok(published?.ok, 'company template publish failed');
    const teammate = await bucket.handle(new Request(asset, { headers: { authorization: `Bearer ${store.createSession(admin.id).token}` } }));
    assert.ok(teammate?.ok, 'company template is unavailable to teammates');
    const shared = await teammate.json() as typeof template;
    assert.deepEqual(shared, template);
    const teamGrant = grants.createGrant({ ...grantPolicy, label: org.displayName, expiresAt });
    const credit = grants.redeem(grants.share(teamGrant.id, policy.grant.seats, null).code, member.id, 'Student');
    assert.ok(credit.ok, 'team compute credit was unavailable');
    const job = grants.admitRun(credit.token, { id: policy.grant.job, runnable: true, holdMicros: policy.grant.holdMicros });
    assert.ok(job.ok, 'team compute credit did not admit the exercise');
    grants.settle(teamGrant.id, job.jobRef, policy.grant.costMicros, policy.grant.elapsedSeconds);
    assert.equal(grants.spent(teamGrant.id), policy.grant.costMicros);

    const room = roomDevice(root, member.id, `org:${membership.orgId}`, policy.rooms.company);
    try {
      const visible = room.read(room.show(`${org.displayName} · ${shared.name} · 다음 실행 ${shared.next}`).id);
      return { visible, organization: org.displayName, next };
    } finally { room.close(); }
  } finally {
    grants.db.close();
    bucket.close();
    world.close();
  }
}

async function morningJourney(ctx: SimWorldScenarioContext, root: string) {
  const member = `member-${ctx.seed}`;
  const db = new Database(':memory:');
  const freshKey = await createBackupRecoveryKeyPair();
  const oldKey = await createBackupRecoveryKeyPair();
  const recovery = await createBackupRecoveryKeyPair();
  const sender = await createBackupSenderKeyPair();
  const { feed, newLogin, profile, asideProfile } = policy.browser;
  const session = { account: member, profile, asideProfile, host: new URL(feed).hostname };
  const original = vaultDevice(join(root, 'original'));
  const credential = randomBytes(VAULT_KEK_BYTES).toString('hex');
  await saveValue(original, policy.vault.imageSlot, credential);
  const plaintext = Buffer.from(JSON.stringify({ session, credential: await original.getValue(policy.vault.imageSlot) }));
  const devices = createMemberDeviceStore(db);
  const bind = (name: string, key: Uint8Array) => devices.bind(member, { name, pubkeyFpr: fingerprint(key), platform: 'desktop', appVersion: 'sim' }, { devicesMax: policy.devicesMax });
  let restored: { session: typeof session; credential: string };
  try {
    const old = bind('Original PC', oldKey.publicKey);
    const fresh = bind('New PC', freshKey.publicKey);
    assert.ok(old.outcome === 'bound' && old.device.status === 'approved');
    assert.ok(fresh.outcome === 'bound' && fresh.device.status === 'pending');
    const keys = new Map([[old.device.deviceId, oldKey.publicKey], [fresh.device.deviceId, freshKey.publicKey]]);
    const backup = () => encryptApprovedDeviceBackup({ memberId: member, devices, publicKeyForDevice: id => keys.get(id),
      plaintext, recoveryPublicKey: recovery.publicKey, sender });
    const before = await backup();
    const open = (envelope: typeof before) => decryptMemberBackup(envelope, freshKey, {
      id: envelope.id, minGeneration: envelope.generation, trustedSenderPublicKey: sender.publicKey,
    });
    await assert.rejects(open(before), /BACKUP_RECOVERY_DENIED/);
    assert.equal(devices.approve(fresh.device.deviceId, 'device')?.status, 'approved');
    const bytes = await open(await backup());
    try { restored = JSON.parse(Buffer.from(bytes).toString()) as typeof restored; }
    finally { bytes.fill(0); }
    assert.ok(restored.credential === credential, 'the restored Vault reference could not be opened');
  } finally {
    plaintext.fill(0);
    db.close();
  }
  const vault = vaultDevice(join(root, 'new-pc'));
  await saveValue(vault, policy.vault.imageSlot, restored.credential);
  const browser = profileSitesWorld(join(root, 'new-pc'));
  browser.signIn(`aside:${restored.session.asideProfile}`, restored.session.host, restored.session.account);
  const visit = await browser.contract.act({ action: 'open', profile: restored.session.profile, owner: member,
    args: { url: feed, asideProfile: restored.session.asideProfile } });
  if (!visit.ok || browser.loads.at(-1)?.account !== member) throw new Error('missing stream: browser profile');
  const login = await browser.contract.act({ action: 'open', profile: restored.session.profile, owner: member, args: { url: newLogin } });
  assert.ok((login.signIn as { needed?: boolean } | undefined)?.needed, 'new login did not request sign-in');

  const room = roomDevice(root, member, `personal:${member}`, policy.rooms.morning);
  try {
    const answer = room.choose(policy.text.save, [{ key: 'save', label: policy.text.save }, { key: 'skip', label: 'Skip' }], 'save');
    assert.equal(answer, 'save');
    const password = randomBytes(VAULT_KEK_BYTES).toString('hex');
    await saveValue(vault, policy.vault.passwordSlot, password, new URL(newLogin).hostname);
    assert.ok(await vault.getValue(policy.vault.passwordSlot) === password, 'new login was not saved');
    assert.ok(cronMatches(policy.morning.cron, now(), { timeZone: policy.company.zone }), 'morning automation did not fire');
    const graphFile = join(root, policy.morning.graphFile);
    writeFileSync(graphFile, stringify(policy.morning.graph));
    const cards: ReturnType<typeof room.show>[] = [];
    const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), NOTIFY_CHANNEL_CONTRACT);
    const providers = registerGraphCapabilityProviderDeclaration(registry, {
      id: 'journey-rooms-notify', tier: 'free', provides: [NOTIFY_CHANNEL_CONTRACT.id],
      invoke: createNotifyCapabilityProvider(message => { cards.push(room.show(message.text)); return true; }),
    });
    const automation = await runGraph(graphFile, { quiet: true, input: { summary: policy.text.summary },
      deps: { root, capabilityProviders: providers } });
    const card = cards.at(-1);
    assert.ok(automation.status === 'done' && card, 'morning summary was not delivered');
    const visible = room.read(card.id);
    const followUp = room.say(policy.text.followUp, card.id);
    assert.ok(followUp.route.includes(policy.rooms.agent), 'morning app request was not routed');
    const app = await runPopupJourney(join(root, 'follow-up'), ctx.seed, `${room.read(followUp.message.id)} · ${visible}`, { slug: policy.apps.followUp });
    if (!app.ok) throw new Error(app.reason);
    const appResult = room.read(room.show(app.visible).id);
    assert.ok(appResult.includes(app.link), 'morning room did not show the follow-up app');
    return { visible, profile: restored.session.profile, appLink: app.link, appResult };
  } finally { room.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CROSS-JOURNEY-SIM-ABC',
  title: 'Room to public link · class to company space · morning on a new PC',
  async run(ctx) {
    try {
      const a = await runPopupJourney(join(ctx.universeRoot, 'popup'), ctx.seed, policy.text.popup);
      if (!a.ok) return { ok: false, reason: a.reason, diff: a.reason };
      ctx.recorder.event('cross-journey.receipt', { journey: 'A', visible: a.visible, link: a.link });
      const b = await companyJourney(join(ctx.universeRoot, 'company'));
      ctx.recorder.event('cross-journey.receipt', { journey: 'B', ...b });
      const c = await morningJourney(ctx, join(ctx.universeRoot, 'morning'));
      ctx.recorder.event('cross-journey.receipt', { journey: 'C', ...c });
      return { ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, reason, diff: reason };
    }
  },
}];
