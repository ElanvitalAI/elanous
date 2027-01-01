// The caller of the door in a running Elanous. Off: nothing is made, no key, no port, no clock. The person's own press («집 안 기기 연결», or
// `eln device on`) opens it for the network of that moment; from then on it follows that yes, also after a restart.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import type { ExecRequestRunner } from '../exec-requests/runner.js';
import { guestsOrUnknown } from './can-do.js';
import { createDeviceDoor, DEVICE_DOOR_PORT, type DeviceDoor } from './door.js';
import { createDevicePauseStore } from './pause.js';
import { announceDoor } from './announce.js';
import { createDeviceList, DEVICES_MOST, doorKeys, type DeviceList, type DeviceRights } from './device-list.js';
import { createDoorSwitch, type DoorState, type Network } from './door-switch.js';
import { createElanousSources } from './elanous-sources.js';
import { HOUSE_DEVICES_PATH } from './house-devices-contract.js';
import { networkFaces, thisNetwork } from './network.js';
import { createOutsideRoad, type RelaySide } from './outside-road.js';
import type { RelayDeviceEnd, RelayDeviceLine } from '../relay/host-connector.js';
import { RIGHTS } from './wire.js';
import { isScreenPlace } from './screen-place.js';
import { PICTURE_MOST } from './show-answer.js';
import { createDoorNotice, type DoorNotice } from './door-notice.js';
import { createStayAwake, type StayAwakeBackend } from './stay-awake.js';
import { sendPushTo, type PushPayload } from '../web-push/sender.js';
import { listSubscriptions, type PushSubscriptionRecord } from '../web-push/subscriptions.js';

export { HOUSE_DEVICES_PATH };

const LOOK_MS = 5_000, ASK_AGAIN_MS = 60_000, BODY_MOST = 4_096; // not-policy: a changed network is seen within seconds, a changed router within a minute

export interface HouseDevicesOptions {
  readonly dir: string;
  readonly runner: () => ExecRequestRunner;
  /** Does this computer belong to a headquarters? */
  readonly federation: () => boolean;
  readonly ledger?: DecisionLedger; readonly platform?: NodeJS.Platform; readonly network?: () => Promise<Network | null>; readonly faces?: () => string; readonly port?: number; readonly lookMs?: number;
  readonly doorNotice?: { readonly subscriptions: () => readonly PushSubscriptionRecord[]; readonly push: (records: readonly PushSubscriptionRecord[], payload: PushPayload) => Promise<unknown>; readonly now?: () => number; readonly waitMs?: number };
  /** Of a trial; absent: this instance's own. */ readonly root?: string;
  /** A trial clock; production uses the system clock. */ readonly now?: () => number;
  /** A trial sleep-inhibitor backend; production uses the native OS. */ readonly stayAwake?: StayAwakeBackend;
  /** An isolated test network; production uses the local multicast socket. */ readonly announce?: typeof announceDoor;
  /** A trial host; production uses the host's push service. */ readonly notifyCondition?: (text: string) => void;
}

export function createHouseDevices(o: HouseDevicesOptions) {
  const platform = o.platform ?? process.platform, network = o.network ?? (() => thisNetwork(platform)), faces = o.faces ?? networkFaces;
  // A person's own Mac or Windows PC. A Linux machine is a server, and a computer of a headquarters is never one person's.
  const offered = (): boolean => (platform === 'darwin' || platform === 'win32') && !o.federation();
  const awake = createStayAwake({ platform, ...(o.stayAwake ? { backend: o.stayAwake } : {}) });
  let made: Promise<{ door: DeviceDoor; devices: DeviceList }> | undefined, door: DeviceDoor | undefined, clock: ReturnType<typeof setInterval> | undefined, last = '', asked = 0, shut = false, over = false, turn: Promise<unknown> = Promise.resolve(), lastClosedReason: string | undefined, lastClosedFace: string | undefined;
  const syncAwake = (): void => { awake.sync(!over && offered() && guestsOrUnknown(o.root ?? effectiveInstanceRoot()) !== 'none'); };
  let notice: DoorNotice | undefined;
  const doorNotice = (): DoorNotice => notice ??= createDoorNotice({
    open: async () => { const state = await follow(sw.on); return { ok: state.state === 'on', state: state.state }; },
    subscriptions: o.doorNotice?.subscriptions ?? listSubscriptions,
    push: o.doorNotice?.push ?? sendPushTo,
    ...(o.doorNotice?.now ? { now: o.doorNotice.now } : {}),
    ...(o.doorNotice?.waitMs !== undefined ? { waitMs: o.doorNotice.waitMs } : {}),
  });
  const make = () => made ??= (async () => {
    const devices = createDeviceList(o.dir);
    door = createDeviceDoor({ keys: await doorKeys(o.dir), devices, pause: createDevicePauseStore(o.dir), now: o.now, root: o.root ?? effectiveInstanceRoot(), sources: { ...createElanousSources({ runner: o.runner(), ledger: o.ledger ?? new DecisionLedger(), ...(o.root ? { root: o.root, configDir: o.dir } : {}) }), ...(o.notifyCondition ? { notifyCondition: o.notifyCondition } : {}) } });
    return { door, devices };
  })().catch((error: unknown) => { made = undefined; throw error; });
  let stopAnnouncement: (() => void) | undefined, homePort: number | undefined;
  const closeHome = (): void => { const stop = stopAnnouncement; stopAnnouncement = homePort = undefined; try { stop?.(); } catch { debug.log('device-door', 'announcement-not-withdrawn'); } door?.closeHome(); };
  /** Being found by itself is a help, not a condition: screens that know the address go on without it, and every later look tries again. */
  const announce = (): void => {
    if (over || stopAnnouncement || homePort === undefined || !door?.isOpen()) return;
    try { stopAnnouncement = (o.announce ?? announceDoor)(homePort); } catch (error) { debug.log('device-door', 'announcement-failed', { error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); }
  };
  const sw = createDoorSwitch({ dir: o.dir, network, offered, door: { listen: async (address) => {
    const home = (await make()).door;
    if (over) throw new Error('house devices stopped');
    homePort = home.listen(address, o.port ?? DEVICE_DOOR_PORT); announce();
    return homePort;
  }, close: closeHome, isOpen: () => door?.isOpen() ?? false } });
  const out = createOutsideRoad({ dir: o.dir, offered, door: async () => (await make()).door });
  /** One change of the door after the other. */
  const inTurn = <T>(step: () => Promise<T>): Promise<T> => { const next = turn.then(step, step); turn = next.catch(() => undefined); return next; };
  const say = async (step: () => Promise<DoorState>): Promise<DoorState | { readonly state: 'cannot-open'; readonly why: 'port' | 'failed' }> => {
    try { return await step(); } catch (error) {
      const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'; debug.log('device-door', 'cannot-open', { why: busy ? 'port' : 'failed', error: error instanceof Error ? error.name : 'unknown' });
      return { state: 'cannot-open', why: busy ? 'port' : 'failed' };
    }
  };
  function watch(): void {
    if (clock || over) return;
    clock = setInterval(() => { // wait-reason: no system tells this process that the network changed
      syncAwake();
      const now = faces();
      if (out.due()) void inTurn(out.follow);
      if (!shut && now === last && Date.now() - asked < ASK_AGAIN_MS) return;
      last = now; asked = Date.now(); void follow(sw.follow);
    }, o.lookMs ?? LOOK_MS);
    clock.unref();
  }
  let kept: Awaited<ReturnType<typeof say>> | undefined; // what the last look found; a page that asks every few seconds costs no new question to the network
  const rest = (): void => { if (clock) clearInterval(clock); clock = undefined; };
  const follow = (step: () => Promise<DoorState>) => inTurn(async () => {
    if (over) return { state: 'off' as const };
    syncAwake();
    last = faces(); asked = Date.now(); const state = kept = await say(step); if (state.state === 'on') announce(); shut = state.state === 'cannot-open'; // the Elanous before this one may still hold the port: the next look tries again
    if (state.state === 'other-network' || state.state === 'no-network' || state.state === 'cannot-open') {
      if (lastClosedReason !== state.state || lastClosedFace !== last) { lastClosedReason = state.state; lastClosedFace = last; doorNotice().changed(state.state); }
    } else if (state.state === 'on' || state.state === 'off' || state.state === 'not-offered') { lastClosedReason = undefined; lastClosedFace = undefined; doorNotice().recovered(); }
    if ((state.state === 'off' && !out.wanted()) || state.state === 'not-offered') rest(); else watch();
    return state;
  });
  const followOutside = (step: () => Promise<unknown>) => inTurn(async () => { if (over) return; await step(); if (out.wanted()) watch(); });
  const answer = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  const rights = (m: Record<string, unknown>): Partial<DeviceRights> => ({ ...(Array.isArray(m.may) ? { may: RIGHTS.filter((r) => (m.may as unknown[]).includes(r)) } : {}), ...(typeof m.titles === 'boolean' ? { titles: m.titles } : {}), ...(typeof m.answers === 'boolean' ? { answers: m.answers } : {}) });

  return {
    /** The relay line of this Elanous is there, or gone. Without the person's yes nothing is named to it. */
    relay(side: RelaySide | undefined): void { out.relay(side); if (side && out.wanted()) void followOutside(out.follow); },
    outsideLine: (far: RelayDeviceLine): RelayDeviceEnd => out.line(far),
    /** At the start of Elanous. Without the person's earlier yes it does nothing at all. */
    start(): void { syncAwake(); if (existsSync(join(o.dir, 'device-door.json'))) void follow(sw.follow); },
    /** Only for the owner: the server checks that before it asks here. */
    async handle(req: Request): Promise<Response> {
      const path = new URL(req.url).pathname.slice(HOUSE_DEVICES_PATH.length), one = /^\/([a-f0-9]{12})$/u.exec(path)?.[1];
      let m: Record<string, unknown> = {};
      if (req.method === 'POST') {
        const text = await req.text(); let said: unknown; try { said = text.length <= (path === '/show' ? PICTURE_MOST + BODY_MOST : BODY_MOST) ? JSON.parse(text || '{}') : null; } catch { said = null; }
        if (!said || typeof said !== 'object' || Array.isArray(said)) return answer({ error: 'bad-request' }, 400);
        m = said as Record<string, unknown>;
      }
      if (path === '/ready' && req.method === 'GET') {
        const devices = door?.readiness() ?? createDeviceList(o.dir).list().map((d) => ({ id: d.id, name: d.name, connected: false, heardAgoMs: null }));
        return answer({ open: door?.isOpen() === true, devices });
      }
      // Unlike the status page, readiness must not follow the switch or open a door.
      if (path === '/readiness' && req.method === 'GET') {
        const devices = door?.deviceList() ?? createDeviceList(o.dir).list().map((d) => ({ ...d, connected: false }));
        return answer({ open: door?.isOpen() === true, devices: devices.map((d) => ({ id: d.id, name: d.name, connected: d.connected, ...('condition' in d && d.condition ? { condition: d.condition } : {}) })) });
      }
      if (path === '' && req.method === 'GET') {
        syncAwake();
        const state = clock && kept && !shut ? kept : await follow(sw.follow), devices = createDeviceList(o.dir);
        return answer({ ...state, port: o.port ?? DEVICE_DOOR_PORT, guestDay: door?.guestDay() ?? false, ...(guestsOrUnknown(o.root ?? effectiveInstanceRoot()) === 'unknown' ? { guestsUnknown: true as const } : {}), waiting: door?.waiting() ?? [], devices: door?.deviceList() ?? devices.list().map((d) => ({ ...d, ...(door?.connection(d.id) ?? { connected: false, awaySince: devices.connections.ensureAway(d.id, new Date().toISOString()).at }) })), most: DEVICES_MOST, outside: out.state(), ...(door ? { paused: door.pauseState().paused, line: door.pauseState().line } : {}) });
      }
      // One picture of the chat on one screen (show-answer.ts). Asking which screens are there opens nothing.
      if (path === '/screens' && req.method === 'GET') return answer({ screens: door?.isOpen() ? door.showing.screens() : [] });
      if (path === '/show' && req.method === 'POST' && typeof m.screen === 'string' && typeof m.id === 'string') {
        if (m.picture === undefined) return answer({ ended: door?.showing.takeDown(m.screen, m.id) ?? false });
        const state = typeof m.picture === 'string' && door?.isOpen() ? door.showing.show(m.screen, { id: m.id, src: m.picture }, m.confirmed === true) : 'asleep';
        debug.log('device-door', 'show', { state, letters: String(m.picture).length }); return answer({ state }, state === 'shown' ? 200 : 409);

      }
      if (path === '/guest-count' && req.method === 'POST' && (m.direction === 'in' || m.direction === 'out')) {
        if (!door?.isOpen()) return answer({ error: 'door-off' }, 409);
        try { door.guestCount(m.direction); return answer({ ok: true }); }
        catch { return answer({ error: 'count-failed' }, 500); }
      }
      if (path === '/notice-action' && req.method === 'POST' && typeof m.token === 'string') {
        // Re-check the network before accepting an action from an earlier notice.
        await follow(sw.follow);
        const state = await doorNotice().approve(m.token);
        return answer(state, state.ok ? 200 : 409);

      }
      if (path === '/pause' && req.method === 'POST') { const state = (await make()).door.pause(typeof m.line === 'string' ? m.line : undefined); return answer({ paused: state.paused, line: state.line }); }
      if (path === '/go' && req.method === 'POST') { const state = (await make()).door.resume(); return answer({ paused: state.paused, line: state.line }); }
      if (path === '/door' && req.method === 'POST' && typeof m.on === 'boolean') { const state = await follow(m.on ? sw.on : sw.off); return answer({ ...state, port: o.port ?? DEVICE_DOOR_PORT }, m.on && state.state !== 'on' ? 409 : 200); }
      if (path === '/outside' && req.method === 'POST' && typeof m.on === 'boolean') { const on = m.on; await followOutside(() => out.choose(on)); return answer({ outside: out.state() }, on && out.state() === 'not-offered' ? 409 : 200); }
      if (path === '/outside/invite' && req.method === 'POST') { const made = out.invite(); return made ? answer(made) : answer({ error: 'outside-off', outside: out.state() }, 409); }
      if (path === '/accept' && req.method === 'POST' && m.now === true && m.digits === undefined) {
        const until = door?.openGuestAdmission();
        return until === undefined ? answer({ ok: false, text: 'Guest-day admission is unavailable.' }, 409) : answer({ ok: true, until });
      }
      if (path === '/accept' && req.method === 'POST' && typeof m.digits === 'string') {
        if (!door?.isOpen() && out.state() !== 'on') return answer({ ok: false, why: 'off', text: '집 안 기기 연결이 꺼져 있습니다.' }, 409);
        if (m.kind !== undefined && (typeof m.ref !== 'string' || !door!.waiting().some((w) => w.ref === m.ref && w.kind === m.kind))) return answer({ ok: false, why: 'wrong', text: 'The screen code is not valid. Please try again.' }, 409);
        const got = door!.accept(m.digits, { ...rights(m), ...(typeof m.name === 'string' ? { name: m.name } : {}) }, typeof m.ref === 'string' ? m.ref : undefined);
        return answer(got, got.ok ? 200 : 409);
      }
      if (one && req.method === 'DELETE') { if (door) return answer({ ended: door.end(one) }); const devices = createDeviceList(o.dir), ended = devices.end(one); devices.connections.clear(one); return answer({ ended }); }
      if (one && req.method === 'POST') {
        if (m.place !== undefined && !isScreenPlace(m.place)) return answer({ error: 'invalid-place' }, 400);
        return answer({ changed: createDeviceList(o.dir).set(one, { ...rights(m), ...(isScreenPlace(m.place) ? { place: m.place } : {}), ...(typeof m.name === 'string' && m.name.trim() ? { name: m.name.trim().slice(0, 40) } : {}) }) });
      }
      return answer({ error: 'not-found' }, 404);
    },
    stop(): void { over = true; rest(); notice?.recovered(); awake.release(); closeHome(); door?.closeOutside(); },
  };
}
export type HouseDevices = ReturnType<typeof createHouseDevices>;
