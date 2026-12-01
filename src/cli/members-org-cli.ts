// ENT-ADMIN-CLI (0.4.5 P0 · ENTERPRISE-SPACE.md §3b, §3i): Platform-admin CLI for enterprise org spaces.
// Commands:
//   eln members org create --slug <slug> --name <displayName> [--plan <plan>] [--trial-until <date>]
//   eln members org code issue <org> [--max-uses <N>] [--until <date>] [--starts-at <date>] [--code <code>]
//   eln members org list
//   eln members org show <org>
//   eln members org members <org>
//   eln members org requests [--status <pending|created|declined>]
//   eln members org admin add <org> <memberId>
//   eln members org plan <org> <plan> [--trial-until <date>] [--status <active|grace|suspended>]
//
// Authorization is fail-closed via `verifyPlatformAdmin` (reusing `ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256`).
import type { Command } from 'commander';
import {
  createOrgAdminStore,
  defaultMembersSqlitePath,
  verifyPlatformAdmin,
  type OrgSignupRequestStatus,
  type OrgStatus,
} from '../nexus/members/org-admin-store.js';

export interface MembersOrgCliDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly defaultDbPath?: () => string;
  readonly output?: { log(message: string): void; error(message: string): void };
  readonly exit?: (code: number) => void;
}

interface SharedOrgOpts {
  db?: string;
  asEmail?: string;
  json?: boolean;
}

const DEFAULT_SIGNUP_BASE_URL = 'https://elanous.ai/members';

function buildSignupLink(baseUrl: string, code: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('code', code);
  return url.toString();
}

export function registerMembersOrgCommands(program: Command, deps: MembersOrgCliDeps = {}): void {
  const io = deps.output ?? console;
  const exit = deps.exit ?? ((code: number) => { process.exitCode = code; });
  const env = deps.env ?? process.env;

  const members =
    program.commands.find(c => c.name() === 'members')
    ?? program.command('members').description('Platform-admin commands for member and enterprise spaces.');

  const org = members
    .command('org')
    .description('Manage enterprise org spaces, signup codes, admins, and plans (platform owner only).')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Caller email verified against ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256')
    .option('--json', 'Print JSON output');

  const withAdminStore = <T>(
    cmd: Command,
    fn: (ctx: {
      store: ReturnType<typeof createOrgAdminStore>;
      actorEmailSha256: string;
      json: boolean;
      opts: Record<string, unknown>;
    }) => T,
  ): void => {
    const opts = cmd.optsWithGlobals() as SharedOrgOpts & Record<string, unknown>;
    const auth = verifyPlatformAdmin({ actorEmail: opts.asEmail, env });
    if (!auth.ok) {
      if (opts.json) {
        io.error(JSON.stringify({ ok: false, error: auth.reason, message: auth.message }));
      } else {
        io.error(auth.message);
      }
      exit(3);
      return;
    }

    const dbPath = opts.db?.trim() || (deps.defaultDbPath ?? defaultMembersSqlitePath)();
    const store = createOrgAdminStore({ path: dbPath, ...(deps.now ? { now: deps.now } : {}) });
    try {
      fn({ store, actorEmailSha256: auth.actorEmailSha256, json: Boolean(opts.json), opts });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isInputError = /invalid |required|must not/i.test(msg);
      if (opts.json) {
        io.error(JSON.stringify({ ok: false, error: msg }));
      } else {
        io.error(`members org: ${msg}`);
      }
      exit(isInputError ? 2 : 1);
    } finally {
      store.close();
    }
  };

  // eln members org create --slug <slug> --name <displayName> [--plan <plan>] [--trial-until <date>]
  org
    .command('create')
    .description('Create an enterprise org space.')
    .requiredOption('--slug <slug>', 'Unique lowercase org slug')
    .requiredOption('--name <displayName>', 'Org display name')
    .option('--plan <plan>', 'Org plan id (default: enterprise-trial)', 'enterprise-trial')
    .option('--trial-until <date>', 'Optional trial end date (YYYY-MM-DD or ISO-8601)')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command) {
      withAdminStore(this, ({ store, actorEmailSha256, json, opts }) => {
        const created = store.createOrg({
          slug: String(opts.slug ?? ''),
          displayName: String(opts.name ?? ''),
          plan: String(opts.plan ?? 'enterprise-trial'),
          trialEndsAt: opts.trialUntil ? String(opts.trialUntil) : null,
          actorEmailSha256,
        });
        if (json) {
          io.log(JSON.stringify({ ok: true, org: created }));
          return;
        }
        io.log(
          `created org ${created.id} slug=${created.slug} name="${created.displayName}" plan=${created.plan} status=${created.status} trial_ends_at=${created.trialEndsAt ?? 'none'}`,
        );
      });
    });

  // eln members org code issue <org> [--max-uses N] [--until <date>] [--starts-at <date>] [--code <code>]
  const codeCmd = org.command('code').description('Manage enterprise org signup codes.');
  codeCmd
    .command('issue')
    .description('Issue an org signup code and print its one-line signup link.')
    .argument('<org>', 'Org id or slug')
    .option('--max-uses <n>', 'Maximum redemptions for this code')
    .option('--until <date>', 'Optional code end date (YYYY-MM-DD or ISO-8601)')
    .option('--starts-at <date>', 'Optional code start date (YYYY-MM-DD or ISO-8601)')
    .option('--code <code>', 'Explicit signup code (generated randomly when omitted)')
    .option('--base-url <url>', 'Signup base URL', DEFAULT_SIGNUP_BASE_URL)
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command, orgRef: string) {
      withAdminStore(this, ({ store, actorEmailSha256, json, opts }) => {
        let maxUses: number | null = null;
        if (opts.maxUses !== undefined) {
          const parsed = Number(opts.maxUses);
          if (!Number.isSafeInteger(parsed) || parsed < 1) {
            throw new Error(`invalid max-uses '${String(opts.maxUses)}' (must be integer >= 1)`);
          }
          maxUses = parsed;
        }
        const issued = store.issueSignupCode({
          orgRef,
          maxUses,
          startsAt: opts.startsAt ? String(opts.startsAt) : null,
          endsAt: opts.until ? String(opts.until) : null,
          ...(opts.code ? { code: String(opts.code) } : {}),
          actorEmailSha256,
        });
        const signupUrl = buildSignupLink(String(opts.baseUrl ?? DEFAULT_SIGNUP_BASE_URL), issued.code.code);
        if (json) {
          io.log(JSON.stringify({ ok: true, org: issued.org, code: issued.code, signupUrl }));
          return;
        }
        io.log(
          `${signupUrl}  # org=${issued.org.slug} code=${issued.code.code} max_uses=${issued.code.maxUses ?? 'unlimited'} ends_at=${issued.code.endsAt ?? 'none'}`,
        );
      });
    });

  // eln members org list
  org
    .command('list')
    .description('List all enterprise org spaces.')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command) {
      withAdminStore(this, ({ store, json }) => {
        const orgs = store.listOrgs();
        if (json) {
          io.log(JSON.stringify({ ok: true, orgs }));
          return;
        }
        if (orgs.length === 0) {
          io.log('no orgs');
          return;
        }
        for (const o of orgs) {
          io.log(
            `${o.id}\t${o.slug}\t${o.displayName}\tplan=${o.plan}\tstatus=${o.status}\tmembers=${o.memberCount}\tcodes=${o.activeCodeCount}\ttrial_ends_at=${o.trialEndsAt ?? 'none'}`,
          );
        }
      });
    });

  // eln members org show <org>
  org
    .command('show')
    .description('Show details, active signup codes, and events for an org.')
    .argument('<org>', 'Org id or slug')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command, orgRef: string) {
      withAdminStore(this, ({ store, json }) => {
        const record = store.getOrg(orgRef);
        if (!record) throw new Error(`org not found: ${orgRef}`);
        const codes = store.listSignupCodes(record.id);
        const membersList = store.listMembers(record.id);
        const events = store.listEvents(record.id);
        if (json) {
          io.log(JSON.stringify({ ok: true, org: record, codes, members: membersList, events }));
          return;
        }
        io.log(`org ${record.id} (${record.slug}) — ${record.displayName}`);
        io.log(`  plan=${record.plan} status=${record.status} trial_ends_at=${record.trialEndsAt ?? 'none'}`);
        io.log(`  members=${membersList.filter(m => !m.leftAt).length} codes=${codes.length} events=${events.length}`);
        for (const c of codes) {
          io.log(
            `  code ${c.code} uses=${c.usesCount}/${c.maxUses ?? 'unlimited'} ends_at=${c.endsAt ?? 'none'} revoked=${c.revokedAt ? 'yes' : 'no'}`,
          );
        }
      });
    });

  // eln members org members <org>
  org
    .command('members')
    .description('List members belonging to an org.')
    .argument('<org>', 'Org id or slug')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command, orgRef: string) {
      withAdminStore(this, ({ store, json }) => {
        const record = store.getOrg(orgRef);
        if (!record) throw new Error(`org not found: ${orgRef}`);
        const list = store.listMembers(record.id);
        if (json) {
          io.log(JSON.stringify({ ok: true, org: record, members: list }));
          return;
        }
        if (list.length === 0) {
          io.log(`no members in org ${record.slug}`);
          return;
        }
        for (const m of list) {
          io.log(
            `${m.memberId}\trole=${m.role}\tname=${m.memberName ?? '-'}\temail=${m.memberEmail ?? '-'}\tvia_code=${m.viaCode ?? '-'}\tjoined_at=${m.joinedAt}\tleft_at=${m.leftAt ?? '-'}`,
          );
        }
      });
    });

  // eln members org requests [--status pending|created|declined]
  org
    .command('requests')
    .description('List enterprise org signup requests submitted without an org code.')
    .option('--status <status>', 'Filter by status (pending | created | declined)')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command) {
      withAdminStore(this, ({ store, json, opts }) => {
        let status: OrgSignupRequestStatus | undefined;
        if (opts.status !== undefined) {
          const s = String(opts.status);
          if (!['pending', 'created', 'declined'].includes(s)) {
            throw new Error(`invalid request status '${s}' (expected pending | created | declined)`);
          }
          status = s as OrgSignupRequestStatus;
        }
        const requests = store.listSignupRequests(status);
        if (json) {
          io.log(JSON.stringify({ ok: true, requests }));
          return;
        }
        if (requests.length === 0) {
          io.log('no org signup requests');
          return;
        }
        for (const r of requests) {
          io.log(
            `${r.id}\tstatus=${r.status}\tcompany="${r.companyName}"\tmember=${r.memberId}\temail=${r.memberEmail ?? '-'}\tnote=${r.contactNote ?? '-'}`,
          );
        }
      });
    });

  // eln members org admin add <org> <memberId>
  const adminCmd = org.command('admin').description('Manage org-scoped admins.');
  adminCmd
    .command('add')
    .description('Promote or add a member as org-admin for an org.')
    .argument('<org>', 'Org id or slug')
    .argument('<memberId>', 'Member id')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command, orgRef: string, memberId: string) {
      withAdminStore(this, ({ store, actorEmailSha256, json }) => {
        const res = store.addOrgAdmin({ orgRef, memberId, actorEmailSha256 });
        if (json) {
          io.log(JSON.stringify({ ok: true, org: res.org, membership: res.membership }));
          return;
        }
        io.log(`org-admin added: org=${res.org.slug} member=${res.membership.memberId} role=${res.membership.role}`);
      });
    });

  // eln members org plan <org> <plan> [--trial-until <date>] [--status <active|grace|suspended>]
  org
    .command('plan')
    .description('Update an org plan (paid transition hook; records org.plan.changed event).')
    .argument('<org>', 'Org id or slug')
    .argument('<plan>', 'Target plan id (e.g. enterprise-trial, enterprise-pro)')
    .option('--trial-until <date>', 'Optional trial end date (YYYY-MM-DD, ISO-8601, or "none" to clear)')
    .option('--status <status>', 'Optional org status (active | grace | suspended)')
    .option('--db <path>', 'Path to members SQLite database')
    .option('--as-email <email>', 'Platform admin email')
    .option('--json', 'Print JSON output')
    .action(function (this: Command, orgRef: string, plan: string) {
      withAdminStore(this, ({ store, actorEmailSha256, json, opts }) => {
        const res = store.setOrgPlan({
          orgRef,
          plan,
          ...(opts.trialUntil !== undefined ? { trialEndsAt: String(opts.trialUntil) } : {}),
          ...(opts.status !== undefined ? { status: String(opts.status) as OrgStatus } : {}),
          actorEmailSha256,
        });
        if (json) {
          io.log(JSON.stringify({ ok: true, before: res.before, after: res.after, event: res.event }));
          return;
        }
        io.log(
          `org plan updated: org=${res.after.slug} ${res.before.plan} -> ${res.after.plan} status=${res.after.status} trial_ends_at=${res.after.trialEndsAt ?? 'none'} event=${res.event.eventType}(${res.event.id})`,
        );
      });
    });
}
