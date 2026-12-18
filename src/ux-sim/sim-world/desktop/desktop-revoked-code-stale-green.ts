// DESKTOP-REVOKED-CODE-STALE-GREEN — after the issuer withdrew a code, Settings › Connections & codes still listed it «✓» (green):
// the list only compared the code's `until` with the clock and never asked the relay. Now every list read asks the relay per row
// (`/v1/grant/me` · seatBadge) and the window asks again while open. Scene on the real IPC handler (registerCodeBenefits → checkedBenefits) ⊕
// the real renderer (stand-in document), against a fake relay:
//   C1  withdrawn (badge revoked · or 403 seat-revoked) → «withdrawn by the issuer», never ✓ · expired → «ended»
//   C2  a withdrawn row says to press Remove to restore the original settings (the same local undo as Remove)
//   E1  relay unreachable → «? could not check (last checked …)» — the row is not green · the last answer's time is kept
//   E2  a bundle with only some rows withdrawn → each row its own state
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { adoptSeat, type SeatEntry } from '../../../../src/kit/compute-grant/client.js';
import { registerCodeBenefits, CODES_LIST_CHANNEL, type CheckedBenefit } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import type { GrantBridge } from '../../../../apps/desktop/src/credit-redeem/renderer.js';
import type { SimWorldScenario } from '../types.js';

const RELAY = 'http://relay.test';
const FUTURE = '2099-01-01T00:00:00Z';
function seat(grant: string, token: string, name: string, until = FUTURE): SeatEntry {
  return { relay: RELAY, grant, seat: `s-${grant}`, token, from: name, jobs: ['text-to-3d'], until, redeemedAt: '2026-12-18T00:00:00Z',
    benefit: { kind: 'credits', name, until }, bundle: true };
}

/** The relay: a live seat · a seat in a withdrawn grant (200 with status revoked) · a seat withdrawn on its own (403) · offline. */
function relay() {
  let offline = false;
  let grantWithdrawn = false;
  const asked: string[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const auth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? '');
    asked.push(`${init?.method ?? 'GET'} ${String(url)} ${auth.replace('Bearer ', '')}`);
    if (offline) throw new TypeError('fetch failed');
    const badge = (extra: object = {}) => Response.json({ badge: { from: 'Sample', jobs: ['text-to-3d'], left: '$1.00', until: FUTURE, ...extra } });
    if (auth === 'Bearer t-live') return badge();
    if (auth === 'Bearer t-grant-off') return grantWithdrawn ? badge({ status: 'revoked' }) : badge();
    if (auth === 'Bearer t-seat-off') return Response.json({ error: { code: 'seat-revoked', message: 'withdrawn' } }, { status: 403 });
    return Response.json({ error: { code: 'unknown-seat', message: 'no such seat' } }, { status: 404 });
  };
  return { fetch, asked, goOffline: () => { offline = true; }, withdrawGrant: () => { grantWithdrawn = true; } };
}

/** Run `load` with stand-in globals, then put every original property back exactly — its own descriptor, or no key at all when there
 *  was none — on success and on failure alike (review #48002 r1 ③ · r1b). The renderer reads these only while it loads. */
export async function withStandInGlobals<T>(values: Record<string, unknown>, load: () => Promise<T>): Promise<T> {
  const saved = Object.keys(values).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  try {
    for (const [k, v] of Object.entries(values)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, enumerable: true, value: v });
    return await load();
  } finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
}

/** The production renderer on a stand-in document: returns the list HTML after each read. */
/** The production renderer (loaded fresh) — `loadRenderer` is the import; a test passes a failing one to check the restore path. */
const loadProductionRenderer = (): Promise<unknown> => import(`../../../../apps/desktop/src/credit-redeem/renderer.js?revoked-${Date.now()}`);
export async function renderList(list: () => Promise<CheckedBenefit[]>, loadRenderer: () => Promise<unknown> = loadProductionRenderer): Promise<() => Promise<string>> {
  let html = '';
  const card = {
    set innerHTML(v: string) { html = v; }, get innerHTML() { return html; },
    querySelector: () => ({ addEventListener() {}, focus() {} }), querySelectorAll: () => [],
  };
  let reads = 0;
  const bridge = {
    onGrantLink() {}, preview: async () => ({ ok: false, message: '' }), accept: async () => ({ ok: false, message: '' }),
    listCodes: async () => { reads += 1; return list(); },
  } as unknown as GrantBridge;
  const timers: Array<() => void> = [];
  await withStandInGlobals({
    document: { getElementById: () => card, documentElement: { hasAttribute: () => false } },
    window: { elanousGrant: bridge },
    navigator: { language: 'en-US' },
    setInterval: ((fn: () => void) => { timers.push(fn); return 0; }) as unknown,
  }, loadRenderer);
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 1)); };
  await settle();
  assert.equal(reads, 1, 'the window reads the list when it opens');
  assert.equal(timers.length, 1, 'the window asks again on a timer while open');
  let first = true;
  return async () => {
    if (!first) { for (const t of timers) t(); await settle(); }
    first = false;
    return html;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-REVOKED-CODE-STALE-GREEN',
  title: 'Connections & codes asks the relay: a withdrawn code is never green · offline = «could not check»',
  async run(ctx) {
    const seatsPath = join(ctx.universeRoot, 'grant-seats.json');
    // E2: one bundle — live · withdrawn grant · seat withdrawn on its own · time over
    await adoptSeat(seat('g-live', 't-live', 'Live credit'), seatsPath);
    await adoptSeat(seat('g-grant-off', 't-grant-off', 'Withdrawn grant'), seatsPath);
    await adoptSeat(seat('g-seat-off', 't-seat-off', 'Withdrawn seat'), seatsPath);
    await adoptSeat(seat('g-old', 't-live', 'Old credit', '2020-01-01T00:00:00Z'), seatsPath);
    const r = relay();
    r.withdrawGrant();

    // the real IPC handler (registerCodeBenefits) — only the Connections & codes window gets an answer
    const h = new Map<string, (e: { sender: { id: number } }) => unknown>();
    registerCodeBenefits({ ipcMain: { handle: (c, fn) => { h.set(c, fn as never); } }, owns: (id) => id === 7, userDataDir: ctx.universeRoot, seatsPath,
      ctx: { codex: {} as never }, fetch: r.fetch });
    const byIpc = await (h.get(CODES_LIST_CHANNEL)!({ sender: { id: 7 } }) as Promise<CheckedBenefit[]>);
    const state = (rows: CheckedBenefit[]) => Object.fromEntries(rows.map((x) => [x.grant, x.status]));
    assert.deepEqual(state(byIpc), { 'g-live': 'active', 'g-grant-off': 'withdrawn', 'g-seat-off': 'withdrawn', 'g-old': 'expired' });
    assert.deepEqual(byIpc.filter((x) => x.active).map((x) => x.grant), ['g-live'], 'C1: only the live code is active');
    assert.deepEqual(await (h.get(CODES_LIST_CHANNEL)!({ sender: { id: 99 } }) as Promise<unknown>), [], 'another window gets nothing');

    // the production renderer, its listCodes wired to the registered IPC handler (the window's own sender id) — like preload.ts
    const r2 = relay();
    const h2 = new Map<string, (e: { sender: { id: number } }) => unknown>();
    registerCodeBenefits({ ipcMain: { handle: (c, fn) => { h2.set(c, fn as never); } }, owns: (id) => id === 7, userDataDir: ctx.universeRoot, seatsPath,
      ctx: { codex: {} as never }, fetch: r2.fetch });
    const read = await renderList(() => h2.get(CODES_LIST_CHANNEL)!({ sender: { id: 7 } }) as Promise<CheckedBenefit[]>);
    const row = (page: string, name: string) => page.split('<div class="offer"').find((x) => x.includes(name)) ?? '';
    const opened = await read();
    assert.match(row(opened, 'Withdrawn grant'), /<b>✓ /, 'before the issuer withdraws it, the code is live');
    // the issuer withdraws the grant while the window is open → the timer's read shows it
    r2.withdrawGrant();
    const html = await read();
    assert.match(row(html, 'Live credit'), /<b>✓ /, 'a live code stays ✓');
    for (const name of ['Withdrawn grant', 'Withdrawn seat']) {
      assert.doesNotMatch(row(html, name), /✓/, `C1: ${name} is not green`);
      assert.match(row(html, name), /withdrawn by the issuer/);
      assert.match(row(html, name), /press Remove to restore your original settings/, 'C2: the way back is named');
      assert.match(row(html, name), /data-remove=/);
    }
    assert.match(row(html, 'Old credit'), /· ended/);
    ctx.recorder.event('codes.checked', { rows: Object.keys(state(byIpc)).length, asked: r.asked.length });

    // E1: the relay cannot be reached — the next timed read shows «could not check» with the last time it answered, never ✓
    r2.goOffline();
    const offline = await read();
    for (const name of ['Live credit', 'Withdrawn grant', 'Withdrawn seat', 'Old credit']) {
      assert.doesNotMatch(row(offline, name), /✓/, `E1: ${name} is not green while unchecked`);
      assert.match(row(offline, name), /<b>\? .*could not check \(last checked /, `E1: ${name} says when it was last checked`);
    }
    // a window that never got an answer (a fresh handler · relay unreachable from the start) says «not checked yet»
    const r3 = relay(); r3.goOffline();
    const h3 = new Map<string, (e: { sender: { id: number } }) => unknown>();
    registerCodeBenefits({ ipcMain: { handle: (c, fn) => { h3.set(c, fn as never); } }, owns: (id) => id === 7, userDataDir: ctx.universeRoot, seatsPath,
      ctx: { codex: {} as never }, fetch: r3.fetch });
    const never = await (h3.get(CODES_LIST_CHANNEL)!({ sender: { id: 7 } }) as Promise<CheckedBenefit[]>);
    assert.ok(never.every((x) => x.status === 'unchecked' && !x.active && !x.checkedAt));
    ctx.recorder.event('codes.offline', { unchecked: never.length });
    return { ok: true };
  },
}];
