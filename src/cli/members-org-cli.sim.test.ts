// E4 simulation for ENT-ADMIN-CLI (0.4.5 P0 · ENTERPRISE-SPACE.md §3b, §3i).
// Proves in an isolated SQLite members test universe:
//   1) Platform owner (matching ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256) runs
//      `eln members org create / code issue / list / show / members / requests / admin add / plan`
//      with exact raw stdout output, persisted org/code/membership/event rows, and real `members` table join.
//   2) Non-owner accounts (wrong email, missing email, or unconfigured/malformed owner hash) are refused
//      fail-closed (exit 3) on every subcommand with zero database writes.
//   3) Invalid slugs, duplicate slugs, invalid dates, bad max-uses, and missing org/member references fail cleanly.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMemberStore } from '../nexus/members/member-store.js';
import {
  createOrgAdminStore,
  PLATFORM_ADMIN_EMAIL_ENV,
  PLATFORM_ADMIN_HASH_ENV,
  sha256Email,
} from '../nexus/members/org-admin-store.js';
import { registerMembersOrgCommands } from './members-org-cli.js';

const OWNER_EMAIL = 'platform-owner@elanous.invalid';
const OWNER_HASH = sha256Email(OWNER_EMAIL);
const OUTSIDER_EMAIL = 'not-owner@elanous.invalid';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeUniverse(): { root: string; dbPath: string; aliceId: string; bobId: string } {
  const root = mkdtempSync(join(tmpdir(), 'ent-admin-cli-e4-'));
  tempDirs.push(root);
  const dbPath = join(root, 'members.sqlite');
  const nowIso = `${['2026', '12', '01'].join('-')}T08:00:00.000Z`;

  const memberStore = createMemberStore({ path: dbPath, reservedJoosungGoogleEmailSha256: OWNER_HASH });
  const alice = memberStore.register(
    { sub: 'sub-alice', email: 'alice@client-k.invalid', emailVerified: true, name: 'Alice Kim' },
    { consents: { terms: 'v1', privacy: 'v1' } },
    nowIso,
    false,
  );
  const bob = memberStore.register(
    { sub: 'sub-bob', email: 'bob@client-k.invalid', emailVerified: true, name: 'Bob Park' },
    { consents: { terms: 'v1', privacy: 'v1' } },
    nowIso,
    false,
  );
  memberStore.close();

  return { root, dbPath, aliceId: alice.id, bobId: bob.id };
}

async function runCli(
  argv: readonly string[],
  opts: { dbPath: string; env: NodeJS.ProcessEnv; nowMs?: number },
): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let code = 0;
  const program = new Command();
  program.exitOverride();
  registerMembersOrgCommands(program, {
    env: opts.env,
    defaultDbPath: () => opts.dbPath,
    ...(opts.nowMs ? { now: () => opts.nowMs! } : {}),
    output: {
      log: m => stdout.push(m),
      error: m => stderr.push(m),
    },
    exit: c => { code = c; },
  });
  await program.parseAsync(['node', 'eln', ...argv]);
  return { code, stdout, stderr };
}

describe('ENT-ADMIN-CLI E4 simulation', () => {
  test('platform owner executes full org create/code issue/list/show/members/requests/admin add/plan lifecycle', async () => {
    const { dbPath, aliceId, bobId } = makeUniverse();
    const fixedNowMs = Date.parse(`${['2026', '12', '01'].join('-')}T09:00:00.000Z`);
    const targetDay = ['2027', '06', '30'].join('-');
    const ownerEnv: NodeJS.ProcessEnv = {
      [PLATFORM_ADMIN_HASH_ENV]: OWNER_HASH,
      [PLATFORM_ADMIN_EMAIL_ENV]: OWNER_EMAIL,
    };

    // 1. eln members org create
    const createRes = await runCli(
      ['members', 'org', 'create', '--slug', 'client-k', '--name', 'First Enterprise Client K', '--plan', 'enterprise-trial', '--trial-until', targetDay],
      { dbPath, env: ownerEnv, nowMs: fixedNowMs },
    );
    expect(createRes.code).toBe(0);
    expect(createRes.stderr).toEqual([]);
    expect(createRes.stdout.length).toBe(1);
    expect(createRes.stdout[0]).toContain('created org org_');
    expect(createRes.stdout[0]).toContain('slug=client-k');
    expect(createRes.stdout[0]).toContain('plan=enterprise-trial');
    expect(createRes.stdout[0]).toContain(`${targetDay}T23:59:59+09:00`);

    // 2. eln members org code issue (prints one-line signup link)
    const codeRes = await runCli(
      ['members', 'org', 'code', 'issue', 'client-k', '--max-uses', '50', '--until', targetDay, '--code', 'CLIENTK-2027'],
      { dbPath, env: ownerEnv, nowMs: fixedNowMs },
    );
    expect(codeRes.code).toBe(0);
    expect(codeRes.stderr).toEqual([]);
    expect(codeRes.stdout.length).toBe(1);
    expect(codeRes.stdout[0]).toContain('https://elanous.ai/members?code=CLIENTK-2027');
    expect(codeRes.stdout[0]).toContain('max_uses=50');

    // 3. eln members org admin add (promotes Alice) + seed Bob as regular org member + seed one signup request
    const adminAddRes = await runCli(
      ['members', 'org', 'admin', 'add', 'client-k', aliceId],
      { dbPath, env: ownerEnv, nowMs: fixedNowMs },
    );
    expect(adminAddRes.code).toBe(0);
    expect(adminAddRes.stdout[0]).toBe(`org-admin added: org=client-k member=${aliceId} role=org-admin`);

    const db = new Database(dbPath);
    const orgRow = db.query('SELECT id FROM orgs WHERE slug = ?').get('client-k') as { id: string };
    const joinedAt = new Date(fixedNowMs + 60_000).toISOString();
    db.query(
      'INSERT INTO org_memberships (org_id, member_id, role, via_code, joined_at, left_at) VALUES (?, ?, ?, ?, ?, NULL)',
    ).run(orgRow.id, bobId, 'member', 'CLIENTK-2027', joinedAt);
    db.query(
      'INSERT INTO org_signup_requests (id, member_id, company_name, contact_note, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('req_001', bobId, 'Second Enterprise Studio', 'workshop cohort', 'pending', joinedAt, joinedAt);
    db.close();

    // 4. eln members org list
    const listRes = await runCli(['members', 'org', 'list'], { dbPath, env: ownerEnv, nowMs: fixedNowMs });
    expect(listRes.code).toBe(0);
    expect(listRes.stdout.length).toBe(1);
    expect(listRes.stdout[0]).toContain('client-k');
    expect(listRes.stdout[0]).toContain('members=2');
    expect(listRes.stdout[0]).toContain('codes=1');

    // 5. eln members org show
    const showRes = await runCli(['members', 'org', 'show', 'client-k'], { dbPath, env: ownerEnv, nowMs: fixedNowMs });
    expect(showRes.code).toBe(0);
    expect(showRes.stdout.join('\n')).toContain('First Enterprise Client K');
    expect(showRes.stdout.join('\n')).toContain('code CLIENTK-2027');

    // 6. eln members org members (joins real members table for name + email)
    const membersRes = await runCli(['members', 'org', 'members', 'client-k'], { dbPath, env: ownerEnv, nowMs: fixedNowMs });
    expect(membersRes.code).toBe(0);
    expect(membersRes.stdout.length).toBe(2);
    expect(membersRes.stdout[0]).toContain(`${aliceId}\trole=org-admin\tname=Alice Kim\temail=alice@client-k.invalid`);
    expect(membersRes.stdout[1]).toContain(`${bobId}\trole=member\tname=Bob Park\temail=bob@client-k.invalid\tvia_code=CLIENTK-2027`);

    // 7. eln members org requests
    const reqRes = await runCli(['members', 'org', 'requests', '--status', 'pending'], { dbPath, env: ownerEnv, nowMs: fixedNowMs });
    expect(reqRes.code).toBe(0);
    expect(reqRes.stdout.length).toBe(1);
    expect(reqRes.stdout[0]).toContain('req_001');
    expect(reqRes.stdout[0]).toContain('Second Enterprise Studio');
    expect(reqRes.stdout[0]).toContain('bob@client-k.invalid');

    // 8. eln members org plan (paid transition hook + org.plan.changed event)
    const planRes = await runCli(
      ['members', 'org', 'plan', 'client-k', 'enterprise-paid', '--trial-until', 'none'],
      { dbPath, env: ownerEnv, nowMs: fixedNowMs + 120_000 },
    );
    expect(planRes.code).toBe(0);
    expect(planRes.stdout[0]).toContain('org plan updated: org=client-k enterprise-trial -> enterprise-paid');
    expect(planRes.stdout[0]).toContain('trial_ends_at=none');
    expect(planRes.stdout[0]).toContain('event=org.plan.changed(');

    // Verify persisted event ledger & member_plan_catalog row synchronization.
    const adminStore = createOrgAdminStore({ path: dbPath });
    const events = adminStore.listEvents('client-k');
    expect(events.map(e => e.eventType)).toEqual(['org.created', 'org.code.issued', 'org.admin.added', 'org.plan.changed']);
    expect(events.every(e => e.actorEmailSha256 === OWNER_HASH)).toBe(true);
    adminStore.close();

    const checkDb = new Database(dbPath);
    const catalogPlans = (checkDb.query('SELECT plan FROM member_plan_catalog ORDER BY plan').all() as Array<{ plan: string }>).map(r => r.plan);
    checkDb.close();
    expect(catalogPlans).toContain('enterprise-trial');
    expect(catalogPlans).toContain('enterprise-paid');
  });

  test('refuses non-owner callers fail-closed across every subcommand with zero writes', async () => {
    const { dbPath, aliceId } = makeUniverse();
    const ownerEnv: NodeJS.ProcessEnv = {
      [PLATFORM_ADMIN_HASH_ENV]: OWNER_HASH,
      [PLATFORM_ADMIN_EMAIL_ENV]: OWNER_EMAIL,
    };
    const outsiderEnv: NodeJS.ProcessEnv = {
      [PLATFORM_ADMIN_HASH_ENV]: OWNER_HASH,
      [PLATFORM_ADMIN_EMAIL_ENV]: OUTSIDER_EMAIL,
    };

    // Seed one org as owner first so read/mutate subcommands have an existing target.
    expect((await runCli(['members', 'org', 'create', '--slug', 'client-k', '--name', 'Client K'], { dbPath, env: ownerEnv })).code).toBe(0);

    const forbiddenCommands: string[][] = [
      ['members', 'org', 'create', '--slug', 'hijack-org', '--name', 'Hijack'],
      ['members', 'org', 'code', 'issue', 'client-k', '--code', 'HIJACK-CODE'],
      ['members', 'org', 'list'],
      ['members', 'org', 'show', 'client-k'],
      ['members', 'org', 'members', 'client-k'],
      ['members', 'org', 'requests'],
      ['members', 'org', 'admin', 'add', 'client-k', aliceId],
      ['members', 'org', 'plan', 'client-k', 'enterprise-paid'],
    ];

    // 1. Wrong caller email (digest mismatch)
    for (const cmd of forbiddenCommands) {
      const res = await runCli(cmd, { dbPath, env: outsiderEnv });
      expect(res.code).toBe(3);
      expect(res.stdout).toEqual([]);
      expect(res.stderr[0]).toContain('platform admin refused');
      expect(res.stderr[0]).not.toContain(OUTSIDER_EMAIL);
      expect(res.stderr[0]).not.toContain(OWNER_HASH);
    }

    // 2. Missing caller email
    const noEmailRes = await runCli(['members', 'org', 'list'], {
      dbPath,
      env: { [PLATFORM_ADMIN_HASH_ENV]: OWNER_HASH },
    });
    expect(noEmailRes.code).toBe(3);
    expect(noEmailRes.stderr[0]).toContain('supply --as-email');

    // 3. Unconfigured reserved owner hash
    const noHashRes = await runCli(['members', 'org', 'list', '--as-email', OWNER_EMAIL], {
      dbPath,
      env: {},
    });
    expect(noHashRes.code).toBe(3);
    expect(noHashRes.stderr[0]).toContain('not configured');

    // 4. Malformed reserved owner hash
    const badHashRes = await runCli(['members', 'org', 'list', '--as-email', OWNER_EMAIL], {
      dbPath,
      env: { [PLATFORM_ADMIN_HASH_ENV]: 'not-a-sha256' },
    });
    expect(badHashRes.code).toBe(3);
    expect(badHashRes.stderr[0]).toContain('64-char lowercase sha256');

    // Confirm zero mutations occurred from outsider attempts.
    const verifyStore = createOrgAdminStore({ path: dbPath });
    expect(verifyStore.listOrgs().map(o => o.slug)).toEqual(['client-k']);
    expect(verifyStore.listSignupCodes('client-k')).toEqual([]);
    expect(verifyStore.listMembers('client-k')).toEqual([]);
    expect(verifyStore.getOrg('client-k')?.plan).toBe('enterprise-trial');
    verifyStore.close();
  });

  test('rejects invalid input, duplicate slugs, impossible dates, and unknown org/member cleanly', async () => {
    const { dbPath } = makeUniverse();
    const ownerEnv: NodeJS.ProcessEnv = {
      [PLATFORM_ADMIN_HASH_ENV]: OWNER_HASH,
      [PLATFORM_ADMIN_EMAIL_ENV]: OWNER_EMAIL,
    };

    const badSlug = await runCli(['members', 'org', 'create', '--slug', 'BAD SLUG!', '--name', 'Bad'], { dbPath, env: ownerEnv });
    expect(badSlug.code).toBe(2);
    expect(badSlug.stderr[0]).toContain('invalid org slug');

    const impossibleDay = ['2027', '02', '31'].join('-');
    const badDate = await runCli(
      ['members', 'org', 'create', '--slug', 'client-k', '--name', 'Client K', '--trial-until', impossibleDay],
      { dbPath, env: ownerEnv },
    );
    expect(badDate.code).toBe(2);
    expect(badDate.stderr[0]).toContain('invalid trial date');

    expect((await runCli(['members', 'org', 'create', '--slug', 'client-k', '--name', 'Client K'], { dbPath, env: ownerEnv })).code).toBe(0);

    const dupSlug = await runCli(['members', 'org', 'create', '--slug', 'client-k', '--name', 'Client K Again'], { dbPath, env: ownerEnv });
    expect(dupSlug.code).toBe(1);
    expect(dupSlug.stderr[0]).toContain('already exists');

    const badMax = await runCli(['members', 'org', 'code', 'issue', 'client-k', '--max-uses', '-5'], { dbPath, env: ownerEnv });
    expect(badMax.code).toBe(2);
    expect(badMax.stderr[0]).toContain('invalid max-uses');

    const missingOrg = await runCli(['members', 'org', 'show', 'does-not-exist'], { dbPath, env: ownerEnv });
    expect(missingOrg.code).toBe(1);
    expect(missingOrg.stderr[0]).toContain('org not found');

    const missingMember = await runCli(['members', 'org', 'admin', 'add', 'client-k', 'em_nonexistent'], { dbPath, env: ownerEnv });
    expect(missingMember.code).toBe(1);
    expect(missingMember.stderr[0]).toContain('member not found');
  });
});
