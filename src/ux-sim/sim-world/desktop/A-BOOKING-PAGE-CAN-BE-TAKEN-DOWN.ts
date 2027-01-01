// A-BOOKING-PAGE-CAN-BE-TAKEN-DOWN — owner closes a published booking page, guests see a plain sentence and leave no row,
// owner keeps all bookings and can open the page again under the same address.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { withPartScreen } from '../../../../apps/pwa/src/lib/work-part-screen.js';
import { handleWorks } from '../../../nexus/api/works-route.js';
import { slotsFor, type BookingPart } from '../../../works/parts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PAGE = '<!doctype html><html lang="ko"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';
const HOURS = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['10:00', '20:00']]]));
const BOOKING = {
  kind: 'booking',
  title: '예약',
  timezone: 'Asia/Seoul',
  slotMinutes: 30,
  resources: ['r1'],
  hours: HOURS,
  closedDates: [],
  daysAhead: 30,
  minMinutesAhead: 0,
  maxSlots: 6,
  maxOpenPerVisitor: 3,
  services: [{ id: 'cut', name: '커트', minutes: 30 }],
  fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }],
};

async function pressCloseAndOpenInCard(id: string, root: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
  const React = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
  const { act } = requirePwa('react-test-renderer') as { act: (fn: () => unknown) => Promise<void> };
  const { createRoot } = requirePwa('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');
  const { WorkPageCard } = await import('../../../../apps/pwa/src/components/chat/blocks/WorkPageCard.js');
  const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://app/chat' });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MessageEvent', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys.slice(0, 7)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key as keyof typeof dom.window] });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });

  const request = async (path: string, init?: RequestInit) => {
    const res = await handleWorks(new Request(`http://app${path.startsWith('/v1/works') ? path : `/v1/works${path}`}`, init), { authorize: () => true, root });
    const text = await res.text();
    return { status: res.status, text, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
  };
  const client = new DaemonClient({ baseUrl: '', token: '', provider: '' });
  Object.assign(client, {
    fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await request(path, init);
      if (res.status >= 400) throw new Error(String(res.status));
      return res.body as T;
    },
    fetchResponse: async (path: string, init?: RequestInit): Promise<Response> => {
      const res = await request(path, init);
      return new Response(res.text, { status: res.status, headers: res.body ? { 'content-type': 'application/json' } : {} });
    },
  });

  let app: ReturnType<typeof createRoot> | undefined;
  try {
    app = createRoot(dom.window.document.getElementById('root')!);
    await act(async () => {
      app!.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'owner', setSessionId: () => {}, setConfig: () => {} } }, React.createElement(WorkPageCard, { id })));
      await new Promise((r) => setTimeout(r, 80));
    });
    const closeBtn = dom.window.document.querySelector('[data-elanous-work-close]') as HTMLButtonElement | null;
    if (!closeBtn) return { ok: false, reason: 'missing [data-elanous-work-close] button in WorkPageCard' };
    await act(async () => {
      closeBtn.click();
      await new Promise((r) => setTimeout(r, 80));
    });
    const openBtn = dom.window.document.querySelector('[data-elanous-work-open]') as HTMLButtonElement | null;
    if (!openBtn) return { ok: false, reason: 'missing [data-elanous-work-open] button after closing in WorkPageCard' };
    await act(async () => {
      openBtn.click();
      await new Promise((r) => setTimeout(r, 80));
    });
    if (!dom.window.document.querySelector('[data-elanous-work-close]')) return { ok: false, reason: 'did not return to open state after pressing open in WorkPageCard' };
    return { ok: true };
  } finally {
    if (app) await act(async () => { app!.unmount(); await new Promise((r) => setTimeout(r, 20)); });
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-BOOKING-PAGE-CAN-BE-TAKEN-DOWN',
  title: 'Owner takes a published booking page down, keeps all bookings, and can open it again',
  async run(ctx) {
    const call = async (method: string, path: string, body?: unknown, opts?: { owner?: boolean; lang?: string }) => {
      const owner = opts?.owner ?? true;
      const headers: Record<string, string> = {};
      if (opts?.lang) headers['accept-language'] = opts.lang;
      const res = await handleWorks(
        new Request(`http://app/v1/works${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
        { authorize: () => owner, root: ctx.universeRoot },
      );
      return { status: res.status, body: await res.json() as Record<string, any> };
    };

    const created = await call('POST', '', { html: PAGE });
    if (created.status !== 200 || typeof created.body.id !== 'string') return simWorldFailure('page creation failed', `status ${created.status}`);
    const id = created.body.id;

    const installed = await call('PUT', `/${id}/part`, BOOKING);
    const part = installed.body.parts?.[0] as BookingPart | undefined;
    if (installed.status !== 200 || !part?.id) return simWorldFailure('booking part install failed', `status ${installed.status}`);

    const day = new Date(Date.now() + (2 + ctx.seed) * 86_400_000).toISOString().slice(0, 10);
    const slot1 = slotsFor(part, 'cut', day, '10:00', 'r1')!;
    const slot2 = slotsFor(part, 'cut', day, '11:00', 'r1')!;
    const slot3 = slotsFor(part, 'cut', day, '12:00', 'r1')!;
    const slot4 = slotsFor(part, 'cut', day, '13:00', 'r1')!;
    const slot5 = slotsFor(part, 'cut', day, '14:00', 'r1')!;

    // C1: first guest books
    const first = await call('POST', `/${id}/parts/${part.id}/send`, { id: `guest-1-${ctx.seed}`, content: { service: 'cut', fields: { name: '손님1' } }, slots: slot1 });
    if (first.status !== 200 || first.body.answer !== 'done') return simWorldFailure('first booking failed', `status ${first.status} answer ${first.body.answer}`);

    // Non-owner cannot close or open; gets the answer of a page that does not exist (404 no-such-work)
    const missingClose = await call('POST', '/w-000000000000/close');
    const strangerClose = await call('POST', `/${id}/close`, undefined, { owner: false });
    const strangerOpen = await call('POST', `/${id}/open`, undefined, { owner: false });
    if (strangerClose.status !== missingClose.status || strangerClose.body.error !== missingClose.body.error) {
      return simWorldFailure('non-owner close did not match missing page answer', `stranger ${strangerClose.status}:${strangerClose.body.error} vs missing ${missingClose.status}:${missingClose.body.error}`);
    }
    if (strangerOpen.status !== missingClose.status || strangerOpen.body.error !== missingClose.body.error) {
      return simWorldFailure('non-owner open did not match missing page answer', `stranger ${strangerOpen.status}:${strangerOpen.body.error} vs missing ${missingClose.status}:${missingClose.body.error}`);
    }

    // Owner closes and opens via WorkPageCard button
    const cardCheck = await pressCloseAndOpenInCard(id, ctx.universeRoot);
    if (!cardCheck.ok) return simWorldFailure('WorkPageCard close/open failed', cardCheck.reason);

    // Owner closes via works door
    const closed = await call('POST', `/${id}/close`);
    if (closed.status !== 200 || closed.body.closed !== true) return simWorldFailure('owner close failed', `status ${closed.status} closed ${closed.body.closed}`);

    // Second guest reads the plain sentence in their language and leaves no row
    const refusedKo = await call('POST', `/${id}/parts/${part.id}/send`, { id: `guest-2-${ctx.seed}`, content: { service: 'cut', fields: { name: '손님2' } }, slots: slot2 }, { lang: 'ko-KR' });
    const refusedEn = await call('POST', `/${id}/parts/${part.id}/send`, { id: `guest-2b-${ctx.seed}`, content: { service: 'cut', fields: { name: 'Guest2' } }, slots: slot2 }, { lang: 'en-US' });
    if (refusedKo.body.answer !== 'closed' || typeof refusedKo.body.message !== 'string' || !refusedKo.body.message.trim()) {
      return simWorldFailure('closed page did not answer with closed and Korean sentence', JSON.stringify(refusedKo.body));
    }
    if (refusedEn.body.answer !== 'closed' || typeof refusedEn.body.message !== 'string' || !refusedEn.body.message.trim() || refusedEn.body.message === refusedKo.body.message) {
      return simWorldFailure('closed page did not answer with closed and English sentence', JSON.stringify(refusedEn.body));
    }
    const closedScreen = withPartScreen(PAGE, [part], { standIn: true, closed: true });
    if (!closedScreen.includes('지금은') && !closedScreen.includes('닫혀')) {
      return simWorldFailure('closed screen script did not carry closed sentence', 'missing Korean closed sentence');
    }

    // Owner still sees the first booking, and non-owner cannot read entries
    const entriesAfterClose = await call('GET', `/${id}/entries`);
    if (entriesAfterClose.status !== 200 || !Array.isArray(entriesAfterClose.body.entries) || entriesAfterClose.body.entries.length !== 1) {
      return simWorldFailure('entries were lost or leaked a refused row after close', `count ${entriesAfterClose.body.entries?.length}`);
    }
    const strangerEntries = await call('GET', `/${id}/entries`, undefined, { owner: false });
    if (strangerEntries.status !== 401) return simWorldFailure('non-owner read entries', `status ${strangerEntries.status}`);

    // Owner opens the same page again under the same address
    const reopened = await call('POST', `/${id}/open`);
    if (reopened.status !== 200 || reopened.body.closed !== false || reopened.body.id !== id) {
      return simWorldFailure('owner reopen failed', `status ${reopened.status} closed ${reopened.body.closed}`);
    }
    const third = await call('POST', `/${id}/parts/${part.id}/send`, { id: `guest-3-${ctx.seed}`, content: { service: 'cut', fields: { name: '손님3' } }, slots: slot3 });
    if (third.status !== 200 || third.body.answer !== 'done') return simWorldFailure('booking after reopen failed', `answer ${third.body.answer}`);

    // E1: Two bookings arrive in the same moment as the closing: each is either whole in the list or refused, never both
    const [raceA, raceB, raceClose] = await Promise.all([
      call('POST', `/${id}/parts/${part.id}/send`, { id: `race-a-${ctx.seed}`, content: { service: 'cut', fields: { name: 'A' } }, slots: slot4 }),
      call('POST', `/${id}/parts/${part.id}/send`, { id: `race-b-${ctx.seed}`, content: { service: 'cut', fields: { name: 'B' } }, slots: slot5 }),
      call('POST', `/${id}/close`),
    ]);
    if (raceClose.status !== 200) return simWorldFailure('concurrent close failed', `status ${raceClose.status}`);
    for (const r of [raceA, raceB]) {
      if (r.body.answer !== 'done' && r.body.answer !== 'closed') return simWorldFailure('concurrent booking gave unexpected answer', String(r.body.answer));
    }
    const finalEntries = (await call('GET', `/${id}/entries`)).body.entries as Array<{ id: string; slots: string[] }>;
    const checkRace = (idVal: string, ans: string, expectedSlot: string) => {
      const found = finalEntries.filter((e) => e.id === idVal);
      if (ans === 'done') return found.length === 1 && found[0]!.slots.join(',') === expectedSlot;
      return found.length === 0;
    };
    if (!checkRace(`race-a-${ctx.seed}`, raceA.body.answer, slot4.join(',')) || !checkRace(`race-b-${ctx.seed}`, raceB.body.answer, slot5.join(','))) {
      return simWorldFailure('concurrent booking was half-written or inconsistent with answer', JSON.stringify({ raceA: raceA.body.answer, raceB: raceB.body.answer, finalIds: finalEntries.map((e) => e.id) }));
    }

    ctx.recorder.event('work.takedown', { seed: ctx.seed, kept: finalEntries.length, raceAnswers: [raceA.body.answer, raceB.body.answer] });
    return { ok: true };
  },
}];
