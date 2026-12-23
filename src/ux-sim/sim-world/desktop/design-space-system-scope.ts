// Exercises the board creation entry point against two synthetic enterprise spaces.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createDesignStore } from '../../../design/design-store.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-SPACE-SYSTEM-SCOPE',
  title: 'A space brand applies only to its members',
  async run(ctx) {
    setTestStateRoot(ctx.universeRoot);
    const members = createMemberStore();
    try {
      const register = (id: string) => members.register({ sub: id, email: `${id}@example.test`, emailVerified: true, name: id }, { consents: { privacy: 'v1', terms: 'v1' } });
      const admin = register('admin');
      const aMember = register('member-a');
      const bMember = register('member-b');
      const a = members.createOrg({ slug: 'space-a', displayName: 'A', createdBy: admin.id });
      const b = members.createOrg({ slug: 'space-b', displayName: 'B', createdBy: bMember.id });
      members.addOrgMember({ orgId: a.id, memberId: admin.id, role: 'org-admin' });
      members.addOrgMember({ orgId: a.id, memberId: aMember.id });
      members.addOrgMember({ orgId: b.id, memberId: bMember.id });
      const request = async (spaceId: string, memberId: string, method: string, body?: object) => {
        const url = new URL(DESIGN_BOARDS_PATH, 'http://sim');
        url.searchParams.set('space', spaceId);
        const session = members.createSession(memberId);
        return handleDesignBoards(new Request(url, { method, headers: { cookie: `__Host-elanous_member_session=${session.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), DESIGN_BOARDS_PATH);
      };
      const locked = await request(a.id, admin.id, 'POST', { action: 'lock-space-system', systemId: 'minimal' });
      const readDenied = (await request(a.id, bMember.id, 'GET')).status === 403;
      const writeDenied = (await request(a.id, bMember.id, 'POST', { action: 'lock-space-system', systemId: 'minimal' })).status === 403;
      const ownerUrl = new URL(DESIGN_BOARDS_PATH, 'http://sim'); ownerUrl.searchParams.set('space', a.id);
      const ownerRoot = join(ctx.universeRoot, 'owner'); mkdirSync(ownerRoot, { recursive: true });
      const ownerList = await handleDesignBoards(new Request(ownerUrl), DESIGN_BOARDS_PATH, { resolveRepository: () => ({ repoRoot: ownerRoot, repoSource: 'config' }) });
      const ownerOpens = ownerList.status === 200 && (await ownerList.json() as { defaultSystemId: string | null }).defaultSystemId === null;
      const create = async (spaceId: string, memberId: string, name: string) => {
        const root = join(ctx.universeRoot, name);
        mkdirSync(root, { recursive: true });
        const session = members.createSession(memberId);
        const url = new URL(DESIGN_BOARDS_PATH, 'http://sim');
        url.searchParams.set('space', spaceId);
        const response = await handleDesignBoards(new Request(url, {
          method: 'POST', headers: { cookie: `__Host-elanous_member_session=${session.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ title: name }),
        }), DESIGN_BOARDS_PATH, { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' }) });
        const body = await response.json() as { board?: { id: string; themeTokens: Record<string, string> } };
        const persisted = body.board ? createDesignStore({ projectRoot: root }).loadBoard(body.board.id) : null;
        return { status: response.status, body, persisted };
      };
      const projectA = await create(a.id, aMember.id, 'project-a');
      const projectB = await create(b.id, bMember.id, 'project-b');
      // Two different packs, imported through the same board route the site analysis uses.
      const pack = (site: string, accent: string) => ({
        spec: { url: `https://${site}.invalid/`, slug: site, title: site, description: null, lang: null, colors: [], fontStacks: [], typeScale: [], sections: [], breakpoints: [], motion: { keyframes: [], honoursReducedMotion: false }, assetRefs: [], unresolved: [] },
        tokens: { url: `https://${site}.invalid/`, requestedUrl: `https://${site}.invalid/`, viewport: { w: 800, h: 600 }, customProperties: { '--primary': accent }, roles: { h1: { __box: { x: 8, y: 12, w: 90, h: 24 }, 'font-size': '24px', color: accent } } },
      });
      const imported = async (spaceId: string, memberId: string, name: string, site: string, accent: string) => {
        const root = join(ctx.universeRoot, name);
        mkdirSync(root, { recursive: true });
        const session = members.createSession(memberId);
        const url = new URL(DESIGN_BOARDS_PATH, 'http://sim');
        url.searchParams.set('space', spaceId);
        const response = await handleDesignBoards(new Request(url, {
          method: 'POST', headers: { cookie: `__Host-elanous_member_session=${session.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'import-webclone', pack: pack(site, accent) }),
        }), DESIGN_BOARDS_PATH, { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' }) });
        const body = await response.json() as { board?: { id: string; themeTokens: Record<string, string> } };
        const persisted = body.board ? createDesignStore({ projectRoot: root }).loadBoard(body.board.id) : null;
        return { status: response.status, tokens: persisted?.themeTokens ?? {} };
      };
      const importA = await imported(a.id, aMember.id, 'import-a', 'alpha', '#112233');
      const importB = await imported(b.id, bMember.id, 'import-b', 'beta', '#445566');
      const checks = {
        locked: locked.status === 200,
        a: projectA.status === 201 && projectA.body.board?.themeTokens['--bg'] === '#ffffff' && projectA.persisted?.themeTokens['--bg'] === '#ffffff',
        b: projectB.status === 201 && !!projectB.persisted && Object.keys(projectB.persisted.themeTokens).length === 0,
        readDenied, writeDenied, ownerOpens,
        // The locked space keeps its own brand (--bg, --accent) and keeps the pack's extracted tokens beside it.
        importA: importA.status === 201 && importA.tokens['--bg'] === '#ffffff' && importA.tokens['--accent'] === '#111111' && importA.tokens['--primary'] === '#112233' && importA.tokens['--site-role-h1--color'] === '#112233' && importA.tokens['--site-role-h1--font-size'] === '24px',
        // No lock: the second pack keeps the tokens its own analysis derived, and the first space's brand does not leak in.
        importB: importB.status === 201 && importB.tokens['--primary'] === '#445566' && importB.tokens['--accent'] === '#445566' && importB.tokens['--site-role-h1--color'] === '#445566' && importB.tokens['--bg'] !== '#ffffff',
      };
      ctx.recorder.event('design.space-system.check', checks);
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks), reason: 'Space system was not applied to the member project' };
    } finally { members.close(); setTestStateRoot(null); }
  },
}];
