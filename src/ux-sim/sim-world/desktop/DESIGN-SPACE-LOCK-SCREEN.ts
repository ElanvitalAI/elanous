import { mkdirSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { nexusRootDir, setTestStateRoot } from '../../../nexus/paths.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import SpaceHomePage from '../../../../apps/pwa/src/app/space/page.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { createDesignBoard } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act } = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
const { createRoot } = requirePwa('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-SPACE-LOCK-SCREEN', title: 'Space administrators choose a shared design system',
  async run(ctx) {
    setTestStateRoot(ctx.universeRoot);
    const members = createMemberStore();
    const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'file:///space' });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const original = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const storage = new Map<string, string>();
    const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
    for (const key of keys.slice(0, 6)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key as keyof typeof dom.window] });
    Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    const root = createRoot(dom.window.document.getElementById('root')!);
    try {
      const register = (id: string) => members.register({ sub: id, email: `${id}@example.test`, emailVerified: true, name: id }, { consents: { privacy: 'v1', terms: 'v1' } });
      const admin = register('admin'); const member = register('member');
      const space = members.createOrg({ slug: 'space', displayName: 'Space', createdBy: admin.id });
      members.addOrgMember({ orgId: space.id, memberId: admin.id, role: 'org-admin' });
      members.addOrgMember({ orgId: space.id, memberId: member.id });
      const project = join(ctx.universeRoot, 'project'); mkdirSync(project, { recursive: true });
      const snapshot = { defaultSpaceId: space.id, spaces: [{ id: space.id, kind: 'org', slug: 'space', displayName: 'Space', storage: { usedBytes: 0, limitBytes: null }, apps: [] }] };
      let session = members.createSession(admin.id);
      let emptySystems = false;
      let unavailable = false;
      let signedOut = false;
      const client = {
        fetchJson: async (path: string) => { if (path === '/v1/space/home') return snapshot; throw new Error('Unavailable'); },
        fetchResponse: async (path: string, init?: RequestInit) => {
          const url = new URL(path, 'file:///');
          if (unavailable) throw new Error('Design systems could not be loaded.');
          if (emptySystems) return Response.json({ ok: true, defaultSystemId: null, choiceKnown: true, canLock: false, systems: [] });
          const headers = new Headers(init?.headers); if (!signedOut) headers.set('cookie', `__Host-elanous_member_session=${session.token}`);
          return handleDesignBoards(new Request(url, { ...init, headers }), url.pathname, { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }) });
        },
      };
      const render = async () => { await act(async () => { root.render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never }, createElement(SpaceHomePage))); }); };
      const card = () => dom.window.document.querySelector('[aria-label="Design system of this space"]');
      await render();
      const adminCard = card();
      if (!adminCard || !adminCard.textContent?.includes('Everyone can choose')) throw new Error(`Admin card unavailable: ${dom.window.document.body.textContent}`);
      const minimal = [...adminCard.querySelectorAll('li')].find(row => row.textContent?.includes('Minimal'));
      const button = minimal?.querySelector('button');
      if (!button || button.textContent !== 'Use for this space') throw new Error('Admin cannot select Minimal');
      await act(async () => { button.dispatchEvent(new dom.window.Event('click', { bubbles: true })); });
      if (!card()?.textContent?.includes('Current choice: Minimal')) throw new Error('Admin choice was not shown');
      session = members.createSession(member.id);
      await act(async () => { root.render(null); });
      await render();
      if (!card()?.textContent?.includes('Current choice: Minimal') || card()?.querySelector('button')) throw new Error('Member choice or controls incorrect');
      const denied = await client.fetchResponse(`${DESIGN_BOARDS_PATH}?space=${encodeURIComponent(space.id)}`, { method: 'POST', body: JSON.stringify({ action: 'unlock-space-system' }) });
      const deniedLock = await client.fetchResponse(`${DESIGN_BOARDS_PATH}?space=${encodeURIComponent(space.id)}`, { method: 'POST', body: JSON.stringify({ action: 'lock-space-system', systemId: 'minimal' }) });
      if (denied.status !== 403 || deniedLock.status !== 403) throw new Error('Member was allowed to change the lock');
      const made = await createDesignBoard(client, { title: 'Member board' });
      if (!made.ok || made.board.themeTokens['--bg'] !== '#ffffff' || made.board.themeTokens['--accent'] !== '#111111') throw new Error('Member board did not inherit Minimal tokens');
      session = members.createSession(admin.id);
      await act(async () => { root.render(null); }); await render();
      const unlock = [...card()!.querySelectorAll('button')].find(item => item.textContent === 'Let everyone choose');
      if (!unlock) throw new Error('Admin cannot clear the lock');
      await act(async () => { unlock.dispatchEvent(new dom.window.Event('click', { bubbles: true })); });
      if (!card()?.textContent?.includes('Current choice: Everyone can choose')) throw new Error('Clearing the choice failed');
      const afterUnlock = await client.fetchResponse(`${DESIGN_BOARDS_PATH}?space=${encodeURIComponent(space.id)}`);
      if ((await afterUnlock.json()).defaultSystemId !== null) throw new Error('Cleared choice was not persisted');
      // The locked system was deleted from the computer: the card still opens and the administrator can clear the lock.
      const locks = new Database(join(nexusRootDir(), 'members', 'space-design-locks.sqlite'));
      locks.query('INSERT OR REPLACE INTO space_design_locks (space_id, system_id) VALUES (?, ?)').run(space.id, 'deleted-brand'); locks.close();
      await act(async () => { root.render(null); }); await render();
      const clear = [...card()!.querySelectorAll('button')].find(item => item.textContent === 'Let everyone choose') as HTMLButtonElement | undefined;
      if (!card()?.textContent?.includes('files of this design system are gone') || !clear || clear.disabled) throw new Error(`A lock without its files cannot be cleared: ${card()?.textContent}`);
      await act(async () => { clear.dispatchEvent(new dom.window.Event('click', { bubbles: true })); });
      if (!card()?.textContent?.includes('Current choice: Everyone can choose')) throw new Error('Clearing a lock without its files failed');
      // Nobody is signed in to the space: the card says it does not know.
      signedOut = true;
      await act(async () => { root.render(null); }); await render();
      if (!card()?.textContent?.includes('Not known') || card()?.textContent?.includes('Everyone can choose') || card()?.querySelector('button')) throw new Error(`An unknown choice was shown as known: ${card()?.textContent}`);
      signedOut = false;
      emptySystems = true;
      await act(async () => { root.render(null); }); await render();
      if (!card()?.textContent?.includes('No design systems are available to choose.')) throw new Error('Empty list did not explain why there is nothing to choose');
      emptySystems = false; unavailable = true;
      await act(async () => { root.render(null); }); await render();
      if (!card()?.querySelector('[role="alert"]')?.textContent?.includes('could not be loaded')) throw new Error('Failed read was not explained');
      ctx.recorder.event('space.design.lock', { adminChoice: 'minimal', memberCanChange: false, memberRequestStatus: deniedLock.status, boardBackground: made.board.themeTokens['--bg'], cleared: true, emptyExplained: true, errorExplained: true, lostFilesCleared: true, unknownSaid: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(`Space design screen failed: ${String(error)}`, String(error)); }
    finally {
      await act(async () => { root.unmount(); }); members.close(); dom.window.close(); setTestStateRoot(null);
      for (const key of keys) { const descriptor = original.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
