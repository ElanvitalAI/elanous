// ENT-APP-SHARE (0.4.15 P0 · accelerator · ENTERPRISE-SPACE.md):
// Shares deployed member apps inside an enterprise space using org-member session verification:
//   - Active org member -> 200
//   - Unauthenticated / non-member / other-org member -> 401
//   - Revoked / offboarded / deleted member -> 401
//   - `/space/apps` (HTML) & `/v1/space/apps` (JSON) listing personal + active-org shared apps.

import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { nexusRootDir } from '../paths.js';
import type { MemberStore } from './member-store.js';

const SESSION_COOKIE = '__Host-elanous_member_session';
const ORG_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const APP_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

export type AppShareOrgRole = 'member' | 'org-admin';
export type AppShareOrgStatus = 'active' | 'grace' | 'revoked';

export interface AppShareOrgMembership {
  readonly orgId: string;
  readonly memberId: string;
  readonly role: AppShareOrgRole;
  readonly status: AppShareOrgStatus;
}

export interface SharedOrgAppRecord {
  readonly orgId: string;
  readonly appSlug: string;
  readonly ownerMemberId: string;
  readonly title: string;
  readonly appUrl: string;
  readonly sharedAt: string;
}

export interface EnterpriseAppShareOrgPort {
  membershipForMember(memberId: string, orgId: string): AppShareOrgMembership | null;
  membershipsForMember(memberId: string): readonly AppShareOrgMembership[];
}

export interface EnterpriseAppShareApiOptions {
  readonly dbPath: string;
  readonly memberStore: Pick<MemberStore, 'memberForSession' | 'activeForAuth' | 'getOrg' | 'listOrgsForMember' | 'addOrgMember' | 'removeOrgMember'>;
  readonly orgPort?: EnterpriseAppShareOrgPort;
  readonly personalAppsForMember?: (memberId: string) => ReadonlyArray<{ readonly appSlug: string; readonly title: string; readonly appUrl: string }>;
  /**
   * ENT-APP-SHARE-DAEMON-WIRE: who owns a deployed app slug. When wired (the daemon wires the member
   * app-slot ledger), only the slot owner may share it into an org — a member cannot share someone
   * else's app. Unwired keeps the isolated-unit behaviour.
   */
  readonly appOwner?: (appSlug: string) => string | null;
  readonly now?: () => Date;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
    return '#';
  } catch {
    return '#';
  }
}

function readSessionToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth && auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === SESSION_COOKIE) {
      const value = part.slice(eq + 1).trim();
      return value || null;
    }
  }
  return null;
}

export function renderSpaceAppsHtml(input: {
  readonly memberName: string;
  readonly personalApps: ReadonlyArray<{ readonly appSlug: string; readonly title: string; readonly appUrl: string }>;
  readonly orgSharedApps: readonly SharedOrgAppRecord[];
}): string {
  const personalItems = input.personalApps.length === 0
    ? '<li class="empty">No personal apps deployed yet.</li>'
    : input.personalApps
      .map((app) => `<li><a href="${escapeHtml(safeHref(app.appUrl))}" data-app-slug="${escapeHtml(app.appSlug)}">${escapeHtml(app.title)}</a> <span>(${escapeHtml(app.appSlug)})</span></li>`)
      .join('');
  const orgItems = input.orgSharedApps.length === 0
    ? '<li class="empty">No enterprise shared apps available.</li>'
    : input.orgSharedApps
      .map((app) => `<li><a href="${escapeHtml(safeHref(app.appUrl))}" data-org-id="${escapeHtml(app.orgId)}" data-app-slug="${escapeHtml(app.appSlug)}">${escapeHtml(app.title)}</a> <span>[${escapeHtml(app.orgId)} · ${escapeHtml(app.appSlug)}]</span></li>`)
      .join('');

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>Elanous Space Apps</title></head>',
    '<body>',
    `<main data-route="/space/apps">`,
    `<h1>Space Apps — ${escapeHtml(input.memberName)}</h1>`,
    `<section id="personal-apps"><h2>Personal Apps</h2><ul>${personalItems}</ul></section>`,
    `<section id="enterprise-apps"><h2>Enterprise Shared Apps</h2><ul>${orgItems}</ul></section>`,
    '</main>',
    '</body>',
    '</html>',
  ].join('');
}

export function createEnterpriseAppShareApi(options: EnterpriseAppShareApiOptions) {
  mkdirSync(dirname(options.dbPath), { recursive: true });
  const db = new Database(options.dbPath, { create: true });
  try { chmodSync(options.dbPath, 0o600); } catch { /* ignore when POSIX chmod unavailable */ }
  db.run('PRAGMA journal_mode = WAL');
  db.run(`
    CREATE TABLE IF NOT EXISTS org_app_memberships (
      org_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS org_shared_apps (
      org_id TEXT NOT NULL,
      app_slug TEXT NOT NULL,
      owner_member_id TEXT NOT NULL,
      title TEXT NOT NULL,
      app_url TEXT NOT NULL,
      shared_at TEXT NOT NULL,
      revoked_at TEXT,
      PRIMARY KEY (org_id, app_slug)
    );
  `);

  const nowIso = (): string => (options.now ? options.now() : new Date()).toISOString();

  function setOrgMembership(record: AppShareOrgMembership): void {
    const org = options.memberStore.getOrg(record.orgId);
    if (!org) throw new Error('Unknown organization');
    if (record.status === 'revoked') {
      options.memberStore.removeOrgMember(org.id, record.memberId);
    } else {
      options.memberStore.addOrgMember({ orgId: org.id, memberId: record.memberId, role: record.role });
    }
  }

  function appShareStatus(status: 'active' | 'grace' | 'suspended'): AppShareOrgStatus {
    return status === 'suspended' ? 'revoked' : status;
  }

  function resolveMembership(memberId: string, orgId: string): AppShareOrgMembership | null {
    if (options.orgPort) return options.orgPort.membershipForMember(memberId, orgId);
    const org = options.memberStore.getOrg(orgId);
    if (org) {
      const membership = options.memberStore.listOrgsForMember(memberId).find(m => m.orgId === org.id);
      return membership ? { orgId: org.id, memberId, role: membership.role, status: appShareStatus(org.status) } : null;
    }
    return null; // Legacy membership rows are not authority for application access.
  }

  function resolveActiveMemberships(memberId: string): AppShareOrgMembership[] {
    if (options.orgPort) {
      return options.orgPort.membershipsForMember(memberId).filter((m) => m.status !== 'revoked');
    }
    return options.memberStore.listOrgsForMember(memberId).map(m => ({
      orgId: m.orgId, memberId, role: m.role, status: appShareStatus(options.memberStore.getOrg(m.orgId)?.status ?? 'suspended'),
    })).filter(m => m.status !== 'revoked');
  }

  function listSharedAppsForOrgs(orgIds: readonly string[]): SharedOrgAppRecord[] {
    if (orgIds.length === 0) return [];
    const placeholders = orgIds.map(() => '?').join(', ');
    const rows = db.query(`
      SELECT org_id, app_slug, owner_member_id, title, app_url, shared_at
      FROM org_shared_apps
      WHERE revoked_at IS NULL AND org_id IN (${placeholders})
      ORDER BY org_id ASC, app_slug ASC
    `).all(...orgIds) as Array<{
      org_id: string;
      app_slug: string;
      owner_member_id: string;
      title: string;
      app_url: string;
      shared_at: string;
    }>;
    return rows.map((r) => ({
      orgId: r.org_id,
      appSlug: r.app_slug,
      ownerMemberId: r.owner_member_id,
      title: r.title,
      appUrl: r.app_url,
      sharedAt: r.shared_at,
    }));
  }

  function getActiveSharedApp(orgId: string, appSlug: string): SharedOrgAppRecord | null {
    const row = db.query(`
      SELECT org_id, app_slug, owner_member_id, title, app_url, shared_at
      FROM org_shared_apps
      WHERE org_id = ? AND app_slug = ? AND revoked_at IS NULL
    `).get(orgId, appSlug) as {
      org_id: string;
      app_slug: string;
      owner_member_id: string;
      title: string;
      app_url: string;
      shared_at: string;
    } | null;
    if (!row) return null;
    return {
      orgId: row.org_id,
      appSlug: row.app_slug,
      ownerMemberId: row.owner_member_id,
      title: row.title,
      appUrl: row.app_url,
      sharedAt: row.shared_at,
    };
  }

  function authenticate(request: Request) {
    const token = readSessionToken(request);
    if (!token) return null;
    const member = options.memberStore.memberForSession(token, nowIso());
    if (!member) return null;
    if (!options.memberStore.activeForAuth(member.id)) return null;
    return member;
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    // 1. `/space/apps` (HTML) & `/v1/space/apps` (JSON)
    if (pathname === '/space/apps' || pathname === '/v1/space/apps') {
      if (method !== 'GET') return json(405, { error: 'method-not-allowed' });
      const member = authenticate(request);
      if (!member) return json(401, { error: 'unauthorized' });
      const memberships = resolveActiveMemberships(member.id);
      const orgSharedApps = listSharedAppsForOrgs(memberships.map((m) => m.orgId));
      const personalApps = options.personalAppsForMember ? [...options.personalAppsForMember(member.id)] : [];

      if (pathname === '/v1/space/apps') {
        return json(200, {
          member: { id: member.id, name: member.name },
          personalApps,
          orgSharedApps,
        });
      }
      return new Response(
        renderSpaceAppsHtml({ memberName: member.name, personalApps, orgSharedApps }),
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
      );
    }

    // 2. Deployed-app org-member session gate:
    //    GET /v1/members/org-app-access?appSlug=<slug>[&orgId=<orgId>]
    if (pathname === '/v1/members/org-app-access') {
      if (method !== 'GET') return json(405, { error: 'method-not-allowed' });
      const member = authenticate(request);
      if (!member) return json(401, { allowed: false, error: 'unauthorized' });

      const appSlug = (url.searchParams.get('appSlug') ?? '').trim().toLowerCase();
      const orgIdParam = (url.searchParams.get('orgId') ?? '').trim();
      if (!APP_SLUG_RE.test(appSlug)) {
        return json(400, { allowed: false, error: 'invalid-app-slug' });
      }

      if (orgIdParam) {
        if (!ORG_ID_RE.test(orgIdParam)) return json(400, { allowed: false, error: 'invalid-org-id' });
        const membership = resolveMembership(member.id, orgIdParam);
        if (!membership) return json(401, { allowed: false, error: 'org-member-required' });
        if (membership.status === 'revoked') return json(401, { allowed: false, error: 'org-membership-revoked' });
        const shared = getActiveSharedApp(membership.orgId, appSlug);
        if (!shared) return json(401, { allowed: false, error: 'app-not-shared-with-org' });
        return json(200, {
          allowed: true,
          orgId: shared.orgId,
          appSlug: shared.appSlug,
          memberId: member.id,
          role: membership.role,
          accessKind: shared.ownerMemberId === member.id ? 'owner' : 'org-member',
        });
      }

      // Resolve across any org where the caller currently holds non-revoked membership.
      const memberships = resolveActiveMemberships(member.id);
      for (const m of memberships) {
        const shared = getActiveSharedApp(m.orgId, appSlug);
        if (shared) {
          return json(200, {
            allowed: true,
            orgId: shared.orgId,
            appSlug: shared.appSlug,
            memberId: member.id,
            role: m.role,
            accessKind: shared.ownerMemberId === member.id ? 'owner' : 'org-member',
          });
        }
      }
      return json(401, { allowed: false, error: 'org-member-required' });
    }

    // 3. Share / unshare / org-scoped access check:
    //    POST/DELETE /v1/orgs/:orgId/apps/:appSlug/share
    //    GET         /v1/orgs/:orgId/apps/:appSlug/access
    const match = pathname.match(/^\/v1\/orgs\/([^/]+)\/apps\/([^/]+)\/(share|access)$/);
    if (!match) return undefined;

    const orgRef = match[1]!;
    const orgId = options.memberStore.getOrg(orgRef)?.id ?? orgRef;
    const appSlug = match[2]!.toLowerCase();
    const action = match[3]!;
    if (!ORG_ID_RE.test(orgId)) return json(400, { error: 'invalid-org-id' });
    if (!APP_SLUG_RE.test(appSlug)) return json(400, { error: 'invalid-app-slug' });

    const member = authenticate(request);
    if (!member) return json(401, { allowed: false, error: 'unauthorized' });

    const membership = resolveMembership(member.id, orgId);

    if (action === 'access') {
      if (method !== 'GET') return json(405, { error: 'method-not-allowed' });
      if (!membership) return json(401, { allowed: false, error: 'org-member-required' });
      if (membership.status === 'revoked') return json(401, { allowed: false, error: 'org-membership-revoked' });
      const shared = getActiveSharedApp(orgId, appSlug);
      if (!shared) return json(401, { allowed: false, error: 'app-not-shared-with-org' });
      return json(200, {
        allowed: true,
        orgId: shared.orgId,
        appSlug: shared.appSlug,
        memberId: member.id,
        role: membership.role,
        accessKind: shared.ownerMemberId === member.id ? 'owner' : 'org-member',
      });
    }

    // action === 'share' (write operation)
    if (!membership) return json(403, { error: 'org-forbidden', orgId });
    if (membership.status === 'revoked') return json(403, { error: 'org-membership-revoked', orgId });
    if (membership.status === 'grace') return json(403, { error: 'org-grace-read-only', orgId });

    if (method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return json(400, { error: 'invalid-json' });
      }
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const appUrl = typeof body.appUrl === 'string' ? body.appUrl.trim() : '';
      if (!title || safeHref(appUrl) === '#') {
        return json(400, { error: 'title-and-valid-app-url-required' });
      }
      // A live share belongs to its sharer: another member may not overwrite its title/URL; an org-admin may
      // curate it. A NEW share needs the app-slot owner when ownership is wired (admins included).
      const live = getActiveSharedApp(orgId, appSlug);
      const adminCurates = live !== null && membership.role === 'org-admin';
      if (live && live.ownerMemberId !== member.id && !adminCurates) {
        return json(403, { error: 'share-owned-by-another-member' });
      }
      if (!adminCurates && options.appOwner && options.appOwner(appSlug) !== member.id) {
        return json(403, { error: 'app-owner-required' });
      }
      const now = nowIso();
      db.query(`
        INSERT INTO org_shared_apps (org_id, app_slug, owner_member_id, title, app_url, shared_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(org_id, app_slug) DO UPDATE SET
          title = excluded.title,
          app_url = excluded.app_url,
          shared_at = excluded.shared_at,
          owner_member_id = CASE WHEN org_shared_apps.revoked_at IS NULL THEN org_shared_apps.owner_member_id ELSE excluded.owner_member_id END,
          revoked_at = NULL
      `).run(orgId, appSlug, member.id, title, appUrl, now);

      // Answer with the stored row — an admin edit keeps the original owner.
      return json(200, {
        shared: true,
        app: getActiveSharedApp(orgId, appSlug) ?? { orgId, appSlug, ownerMemberId: member.id, title, appUrl, sharedAt: now },
      });
    }

    if (method === 'DELETE') {
      const existing = getActiveSharedApp(orgId, appSlug);
      if (!existing) return json(404, { error: 'not-found' });
      if (membership.role !== 'org-admin' && existing.ownerMemberId !== member.id) {
        return json(403, { error: 'unshare-requires-owner-or-admin' });
      }
      db.query(`UPDATE org_shared_apps SET revoked_at = ? WHERE org_id = ? AND app_slug = ?`).run(nowIso(), orgId, appSlug);
      return json(200, { shared: false, orgId, appSlug });
    }

    return json(405, { error: 'method-not-allowed' });
  }

  return {
    handle,
    setOrgMembership,
    listSharedAppsForOrgs,
    close(): void { db.close(); },
  };
}

/** ENT-APP-SHARE-DAEMON-WIRE: the paths this route owns — the daemon forwards exactly these to the members API. */
export function isEnterpriseAppSharePath(pathname: string): boolean {
  return pathname === '/space/apps' ||
    pathname === '/v1/space/apps' ||
    pathname === '/v1/members/org-app-access' ||
    /^\/v1\/orgs\/[^/]+\/apps\/[^/]+\/(?:share|access)$/.test(pathname);
}

/** Lazily binds enterprise app sharing and `/space/apps` routes. */
export function createEnterpriseAppShareRoute(options: {
  readonly memberStore: Pick<MemberStore, 'memberForSession' | 'activeForAuth' | 'getOrg' | 'listOrgsForMember' | 'addOrgMember' | 'removeOrgMember'>;
  readonly orgPort?: EnterpriseAppShareOrgPort;
  readonly personalAppsForMember?: (memberId: string) => ReadonlyArray<{ readonly appSlug: string; readonly title: string; readonly appUrl: string }>;
  readonly appOwner?: (appSlug: string) => string | null;
  readonly dbPath?: string;
  readonly now?: () => Date;
}) {
  let api: ReturnType<typeof createEnterpriseAppShareApi> | undefined;
  return {
    handle(request: Request): Promise<Response | undefined> | undefined {
      if (!isEnterpriseAppSharePath(new URL(request.url).pathname)) return undefined;
      api ??= createEnterpriseAppShareApi({
        dbPath: options.dbPath ?? join(nexusRootDir(), 'members', 'enterprise-app-share.sqlite'),
        memberStore: options.memberStore,
        ...(options.orgPort ? { orgPort: options.orgPort } : {}),
        ...(options.personalAppsForMember ? { personalAppsForMember: options.personalAppsForMember } : {}),
        ...(options.appOwner ? { appOwner: options.appOwner } : {}),
        ...(options.now ? { now: options.now } : {}),
      });
      return api.handle(request);
    },
    close(): void { api?.close(); api = undefined; },
  };
}
