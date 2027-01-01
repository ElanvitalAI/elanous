// ONE-DOOR-FOR-NOTICES — a door with its own clock and a caught push service, for tests and scenes. Quiet hours are off unless a test
// turns them on: a scene must not depend on the time of day.
import { join } from 'node:path';
import type { PushPayload } from '../web-push/sender.js';
import type { PushSubscriptionRecord } from '../web-push/subscriptions.js';
import { _setNoticeDoorForTest, NoticeDoor, type Beat } from './notice-door.js';
import { NoticeLedger } from './notice-ledger.js';
import { noticePolicy } from './notice-policy.js';

interface Trial { subscriptions?: () => readonly Partial<PushSubscriptionRecord>[]; start?: number; push?: (records: readonly PushSubscriptionRecord[], payload: PushPayload) => Promise<unknown>; decisionLedger?: NonNullable<ConstructorParameters<typeof NoticeDoor>[1]>['decisionLedger'] }

export function trialDoor(dir: string, { subscriptions = () => [{ id: 'phone', label: 'phone' }], start = Date.now(), push, decisionLedger }: Trial = {}) {
  let at = start;
  const sent: { to: (string | undefined)[]; payload: PushPayload }[] = [];
  const door = new NoticeDoor(new NoticeLedger(join(dir, 'notices.db')), { now: () => at, subscriptions: subscriptions as () => readonly PushSubscriptionRecord[],
    decisionLedger, push: async (records, payload) => { sent.push({ to: records.map(record => record.label ?? record.id), payload }); return push?.(records, payload); } });
  door.ledger.saveSettings({ computer: true, phone: true, quiet: { ...noticePolicy().quiet, on: false } });
  _setNoticeDoorForTest(door);
  return {
    door, sent,
    /** Time passes and the door makes its round. */
    pass: async (ms = noticePolicy().road.settle_ms) => { at += ms; await door.tick(); },
    /** The person is at a computer with the app open. */
    beat: (change: Partial<Beat> = {}) => door.beat({ page: 'page', device: 'computer', kind: 'computer', front: true, idleMs: 0, places: [], can: true, zone: 'Asia/Seoul', ...change }),
    close: () => { _setNoticeDoorForTest(undefined); door.ledger.close(); },
  };
}

export async function withTrialDoor<T>(dir: string, run: (trial: ReturnType<typeof trialDoor>) => Promise<T>, how?: Trial): Promise<T> {
  const trial = trialDoor(dir, how);
  try { return await run(trial); } finally { trial.close(); }
}
