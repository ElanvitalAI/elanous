import { randomUUID } from 'node:crypto';
import { listSubscriptions, type PushSubscriptionRecord } from '../web-push/subscriptions.js';
import { sendPushTo, type PushPayload, type SendPushResult } from '../web-push/sender.js';

export type DoorNetworkReason = 'other-network' | 'no-network' | 'cannot-open';
export const DOOR_NETWORK_NOTICE_WAIT_MS = 10_000; // not-policy: suppress a brief network flap, as promised by the guest-day contract

export interface DoorNoticeApproval {
  readonly ok: boolean;
  readonly state: string;
}

export interface DoorNotice {
  changed(reason: DoorNetworkReason): void;
  recovered(): void;
  approve(token: string): Promise<DoorNoticeApproval>;
}

export interface DoorNoticeOptions {
  readonly open: () => Promise<DoorNoticeApproval>;
  readonly subscriptions?: () => readonly PushSubscriptionRecord[];
  readonly push?: (records: readonly PushSubscriptionRecord[], payload: PushPayload) => Promise<SendPushResult | unknown>;
  readonly now?: () => number;
  readonly waitMs?: number;
}

/** The owner's phone gets one capability-scoped action for one network transition. */
export function createDoorNotice(o: DoorNoticeOptions): DoorNotice {
  const subscriptions = o.subscriptions ?? listSubscriptions, push = o.push ?? sendPushTo;
  let timer: ReturnType<typeof setTimeout> | undefined, generation = 0;
  const tokens = new Map<string, number>();
  const clear = (): void => { generation += 1; if (timer) clearTimeout(timer); timer = undefined; tokens.clear(); };
  const say = async (reason: DoorNetworkReason, token: string): Promise<void> => {
    const phones = subscriptions().filter((record) => record.kind !== 'computer').slice(0, 1);
    if (!phones.length) return;
    const words: Record<DoorNetworkReason, [string, string]> = {
      'other-network': ['Door closed on another network', 'The computer is on another network.'],
      'no-network': ['Door closed: no network', 'The computer has no network.'],
      'cannot-open': ['Door could not open', 'The network is available, but the door port could not be opened.'],
    };
    const ko: Record<DoorNetworkReason, [string, string]> = { 'other-network': ['다른 네트워크에서 문이 닫혔어요', '컴퓨터가 다른 네트워크에 연결되었어요.'], 'no-network': ['네트워크가 없어 문이 닫혔어요', '컴퓨터가 네트워크에 연결되지 않았어요.'], 'cannot-open': ['문을 열 수 없어요', '네트워크는 있지만 연결 포트를 열 수 없어요.'] };
    await push(phones, { title: ko[reason][0], body: `${ko[reason][1]} 이 네트워크에서도 열기`, en: { title: words[reason][0], body: `${words[reason][1]} Open on this network.` }, tag: 'device-door-network', kind: 'device-door-network', actions: [{ action: 'open-on-this-network', title: '이 네트워크에서도 열기' }], data: { doorNoticeToken: token, reason } });
  };
  return {
    changed(reason) {
      clear(); const mine = generation, token = randomUUID();
      timer = setTimeout(() => {
        if (mine !== generation) return;
        tokens.set(token, (o.now ?? Date.now)() + 60_000); // not-policy: one-minute capability lifetime
        void say(reason, token).catch(() => { tokens.delete(token); });
      }, o.waitMs ?? DOOR_NETWORK_NOTICE_WAIT_MS); // wait-reason: suppress short network interruptions
      timer.unref();
    },
    recovered() { clear(); },
    async approve(token) {
      const expires = tokens.get(token);
      if (expires === undefined || expires <= (o.now ?? Date.now)()) return { ok: false, state: 'approval-expired' };
      tokens.delete(token);
      return o.open();
    },
  };
}
