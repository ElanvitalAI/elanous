// DESKTOP-APPS-FIND-RUN PR2 (대표 12-06 20:0x «기업 스페이스 제공은 지금 무리 — 개인 차원 한정» · DESKTOP-SHELL-REDESIGN §5h ⑥) —
// person to person through the ONE code door (COMPUTE-GRANT · kind: app). Two machines in one universe:
//   instructor = the REAL `eln app publish` path (publishAppFolder → GrantStore) + the REAL relay (makeGrantRelay)
//   student    = the REAL daemon routes (routeRequest: POST /v1/apps/catalog/redeem · GET /v1/apps/catalog · POST …/run)
//                reaching the instructor's relay, and the REAL page flow (apps-client.ts redeemSharedApp · runApp · openAppInCell).
// Done-when: publish prints a code ELN-XXXX-XXXX, a link <relay>/g/<code> and the app deep link; the link page says it is an app.
// Done-when: the student pastes the LINK → the app is in «Shared with you» (Instructor · demo class · Verified); pasting the CODE
//            alone (no relay known) says to open the link — one line, nothing added.
// Done-when: Run asks the one line first; Allow → installed → the chat page opens it in a cell.
// Done-when: a withdrawn code and an expired code each answer one clear line and add nothing; a bad code says it is not valid.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { loadDesktopAppsPolicy } from '../../../nexus/apps/app-catalog.js';
import { publishAppFolder } from '../../../kit/compute-grant/app-share.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay, REFUSAL_TEXT } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { openAppInCell, redeemSharedApp, runApp, searchApps } from '../../../../apps/pwa/src/lib/apps-client.js';
import { cellLayoutPolicy, takeAppOpenRequest } from '../../../../apps/pwa/src/lib/cell-layout.js';
import type { SimWorldScenario } from '../types.js';

const OWNER = 'sim-owner';
const DAY_MS = 24 * 60 * 60 * 1000;
const RELAY = 'https://instructor-relay.sim';
const PHOTO_BOOTH = {
  id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor',
  description: 'Take a photo, pick a frame, save it to this project.',
  permissions: ['camera', 'project.files:write'], entry: 'https://photo-booth--kd.elanous.app/', version: '1.0.0',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-APPS-SHARE',
  title: 'An instructor shares Photo Booth by code/link → a student adds it to «Shared with you» → Run → cell',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    // ── the instructor's machine: the app folder, the grant store, the relay ─────────────────────────────────────────────
    let clock = new Date('2026-12-06T12:00:00Z');
    const folder = join(ctx.universeRoot, 'instructor', 'photo-booth');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'elanous-app.json'), JSON.stringify(PHOTO_BOOTH));
    const grants = new GrantStore(join(ctx.universeRoot, 'instructor', 'compute-grant', 'grants.db'), () => clock);
    const relay = makeGrantRelay({ store: grants, policy: loadGrantPolicy, adapters: {}, keyFor: async () => null, peer: () => '10.0.0.7', record: () => {}, now: () => clock.getTime() });
    const toRelay = (url: string, init?: RequestInit) => (url.startsWith(RELAY) ? relay.handle(new Request(url, init)) : Promise.resolve(new Response('unreachable', { status: 502 })));

    // ── the student's machine: the daemon routes (reaching the instructor's relay) and the page flow ────────────────────
    const studentRoot = join(ctx.universeRoot, 'student');
    const client = {
      async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${OWNER}`);
        const res = await routeRequest(new Request(`http://nexus.sim${path}`, { ...init, headers }), {
          metaApi: { bearerToken: OWNER, noAuth: false }, appCatalogRoot: studentRoot,
          appCatalogDeps: { fetch: toRelay, install: () => ({ id: '0b6f6c2e-5f7a-4a40-9d3a-2f1e8e7f0a11', name: 'student-laptop' }) },
        } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
        return res ?? new Response(null, { status: 404 });
      },
    };
    const memory = new Map<string, string>();
    const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };

    // 1 · publish: code · link · deep link · the link page.
    const pub = publishAppFolder(folder, { store: grants, policy: loadDesktopAppsPolicy(), base: RELAY, from: 'KD class' });
    if (!pub.ok) return { ok: false, diff: `publish: ${pub.error}` };
    const page = await (await toRelay(pub.link)).text();
    check('publish: one code, its link and deep link · the link page says it is an app', {
      code: /^ELN-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(pub.share.code), link: pub.link === `${RELAY}/g/${pub.share.code}`,
      deep: pub.deepLink.startsWith(`elanous://grant/${pub.share.code}?relay=`), page: page.includes('You were given an app'),
    }, { code: true, link: true, deep: true, page: true });

    // 2 · the code alone (no relay known) asks for the link · the link adds the app to «Shared with you».
    const bare = await redeemSharedApp(client, pub.share.code);
    check('the code alone says to open the link · nothing added', { bare, shared: (await searchApps(client, '')).find((r) => r.id === 'shared')?.apps.length },
      { bare: { ok: false, message: 'Open the shared link, or add the relay address.' }, shared: 0 });
    const added = await redeemSharedApp(client, pub.link);
    const rows = await searchApps(client, 'photo');
    const card = rows.find((r) => r.id === 'shared')?.apps[0];
    check('the link adds it to «Shared with you» (Instructor · KD class · Verified)', {
      added: added.ok ? added.app?.id : added, label: rows.find((r) => r.id === 'shared')?.label,
      card: card ? [card.id, card.publisher, card.verified, card.needsConsent] : null,
    }, { added: 'photo-booth', label: 'Shared with you', card: ['photo-booth', 'Instructor · KD class', true, true] });

    // 3 · Run: the one line → Allow → installed → a cell.
    const ask = await runApp(client, 'photo-booth', null);
    const ok = ask.kind === 'consent' ? await runApp(client, 'photo-booth', ask.consentKey) : ask;
    if (ok.kind === 'opened') openAppInCell(ok.open, ok.app.permissions, { storage, projectId: null, go: () => {} });
    check('Run asks once, then the app opens in a cell', { consent: ask.kind === 'consent' ? ask.consent : null, opened: ok.kind, cell: takeAppOpenRequest(storage, cellLayoutPolicy(), null)?.id ?? null },
      { consent: 'Uses: camera, files in this project', opened: 'opened', cell: 'photo-booth' });

    // 4 · a withdrawn code · an expired code · not a code: one clear line each, nothing added.
    const other = publishAppFolder(folder, { store: grants, policy: loadDesktopAppsPolicy(), base: RELAY, expiresAt: new Date(clock.getTime() + DAY_MS / 2).toISOString() });
    const withdrawn = publishAppFolder(folder, { store: grants, policy: loadDesktopAppsPolicy(), base: RELAY });
    if (!other.ok || !withdrawn.ok) return { ok: false, diff: 'second publish' };
    grants.revokeAppShare(withdrawn.share.code);
    clock = new Date(clock.getTime() + DAY_MS); // past the half-day code
    const lines = [await redeemSharedApp(client, withdrawn.link), await redeemSharedApp(client, other.link), await redeemSharedApp(client, 'ELN-0000-OOOO')];
    check('withdrawn · expired · not a code: one clear line each', lines, [
      { ok: false, message: REFUSAL_TEXT['code-revoked'] }, { ok: false, message: REFUSAL_TEXT['code-expired'] }, { ok: false, message: 'This code is not valid.' },
    ]);
    grants.close();
    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
