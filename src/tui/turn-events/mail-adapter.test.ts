import { describe, expect, test } from 'bun:test';
import { createSeatMailAdapter, createSeatMailBusBridge, mailTurnEvent } from './mail-adapter.js';
import { createTurnEventBus } from './bus.js';
import { createNextTuiQueue } from '../core/queue.js';

function fixture() {
  let at = 1_000_000;
  const logs: Array<[string, Record<string, unknown>]> = [];
  const life: Array<[string, Record<string, unknown>]> = [];
  const mail = createSeatMailAdapter({ now: () => at, pollMs: 15_000, log: (event, data) => { logs.push([event, data]); },
    turnLifeLog: (event, data) => { life.push([event, data]); } });
  return { mail, logs, life, advance: (ms: number) => { at += ms; }, now: () => at };
}

describe('createSeatMailAdapter — one msgId, one owner (D9)', () => {
  test('the plan absorbed #87012 first: the notice watcher seeing it is a duplicate, not a second turn', () => {
    const { mail, logs } = fixture();
    expect(mail.claim('plan', [87012])).toEqual({ granted: [87012], duplicate: [], waiting: [] });
    expect(mail.claim('notice', [87012, 87013])).toEqual({ granted: [87013], duplicate: [87012], waiting: [] });
    expect(mail.owner(87012)).toBe('plan');
    expect(logs[0]).toEqual(['mail-adapter-duplicate', { path: 'notice', msgIds: [87012], owners: ['plan'] }]);
  });

  test('the same path claiming its own msgId again (next poll) is granted, not a duplicate', () => {
    const { mail } = fixture();
    mail.claim('notice', [5]);
    expect(mail.claim('notice', [5, 5])).toEqual({ granted: [5], duplicate: [], waiting: [] });
  });

  test('answered mail never opens a turn again on any path', () => {
    const { mail } = fixture();
    mail.claim('notice', [7]);
    expect(mail.settle('notice', [7], 'responded')).toEqual({ seen: [7], retry: [], gaveUp: [], retryAt: 1_000_000 });
    expect(mail.claim('notice', [7])).toEqual({ granted: [], duplicate: [7], waiting: [] });
    expect(mail.claim('mail-wake', [7])).toEqual({ granted: [], duplicate: [7], waiting: [] });
    expect(mail.owner(7)).toBe('done');
  });

  test('settle touches only the owning path: a mail-wake turn cannot mark the notice path\'s mail seen', () => {
    const { mail } = fixture();
    mail.claim('notice', [9]);
    expect(mail.settle('mail-wake', [9], 'responded').seen).toEqual([]);
    expect(mail.owner(9)).toBe('notice');
  });

  test('release before any turn frees the msgId for another path, with no attempt counted', () => {
    const { mail } = fixture();
    mail.claim('notice', [11]);
    mail.release('notice', [11]);
    expect(mail.owner(11)).toBeNull();
    expect(mail.claim('plan', [11]).granted).toEqual([11]);
  });
});

describe('createSeatMailAdapter — failed turns back off per path (D10 · L7)', () => {
  test('a failed turn parks its mail for one poll period; claim waits, then due() hands it back', () => {
    const { mail, advance } = fixture();
    mail.claim('notice', [21]);
    expect(mail.settle('notice', [21], 'failed')).toEqual({ seen: [], retry: [21], gaveUp: [], retryAt: 1_015_000 });
    expect(mail.claim('notice', [21])).toEqual({ granted: [], duplicate: [], waiting: [21] });
    expect(mail.due('notice')).toEqual([]);
    advance(15_000);
    expect(mail.due('notice')).toEqual([21]);
    expect(mail.claim('notice', [21]).granted).toEqual([21]);
  });

  test('the second failed turn of the same mail gives it up (left unseen) — never a third turn', () => {
    const { mail, advance } = fixture();
    mail.claim('notice', [22]);
    mail.settle('notice', [22], 'failed');
    advance(15_000);
    mail.claim('notice', [22]);
    expect(mail.settle('notice', [22], 'failed')).toEqual({ seen: [], retry: [], gaveUp: [22], retryAt: 1_045_000 });
    expect(mail.claim('notice', [22])).toEqual({ granted: [], duplicate: [22], waiting: [] });
  });

  test('two failed turns in a row open the path\'s circuit: NEW mail waits too, other paths do not', () => {
    const { mail, advance } = fixture();
    mail.claim('notice', [31]);
    mail.settle('notice', [31], 'failed');
    mail.claim('notice', [32]);
    mail.settle('notice', [32], 'failed');
    expect(mail.circuitOpen('notice')).toBe(true);
    expect(mail.claim('notice', [33])).toEqual({ granted: [], duplicate: [], waiting: [33] });
    expect(mail.claim('plan', [34]).granted).toEqual([34]);
    advance(30_000);
    expect(mail.circuitOpen('notice')).toBe(false);
    expect(mail.claim('notice', [33]).granted).toEqual([33]);
  });

  test('20 failing turns in a row: each mail is retried at most once, the back-off doubles and caps at 240s', () => {
    const { mail, advance, now } = fixture();
    const retries: number[] = [];
    const waits: number[] = [];
    for (let turn = 0; turn < 20; turn += 1) {
      const id = 100 + turn;
      const ids = [...mail.due('notice'), id];
      const { granted } = mail.claim('notice', ids);
      const out = mail.settle('notice', granted, 'failed');
      retries.push(out.retry.length);
      waits.push(out.retryAt - now());
      advance(out.retryAt - now());
    }
    // one retry per turn = the newest mail's single retry; the older one is given up on its second turn
    expect(retries).toEqual(Array.from({ length: 20 }, () => 1));
    expect(waits.slice(0, 6)).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 240_000]);
    expect(waits.at(-1)).toBe(240_000);
    // every mail that failed twice is given up: nothing is still owned past its second turn
    expect(mail.owner(100)).toBe('done');
  });

  test('cancelled and stopped are not failures: mail is due at once and the circuit stays shut, but only one re-injection (SEAT-MAIL-COALESCE-NOTICE)', () => {
    const { mail } = fixture();
    mail.claim('notice', [41]);
    expect(mail.settle('notice', [41], 'cancelled')).toEqual({ seen: [], retry: [41], gaveUp: [], retryAt: 1_000_000 });
    expect(mail.circuitOpen('notice')).toBe(false);
    expect(mail.due('notice')).toEqual([41]);
    expect(mail.settle('notice', [41], 'stopped')).toEqual({ seen: [], retry: [], gaveUp: [41], retryAt: 1_000_000 });
    expect(mail.owner(41)).toBe('done');
    expect(mail.circuitOpen('notice')).toBe(false);
    expect(mail.due('notice')).toEqual([]);
  });

  test('an answered turn closes the circuit and resets the back-off', () => {
    const { mail } = fixture();
    mail.claim('notice', [51]);
    mail.settle('notice', [51], 'failed');
    mail.claim('notice', [52]);
    mail.settle('notice', [52], 'failed');
    expect(mail.circuitOpen('notice')).toBe(true);
    mail.claim('plan', [53]);
    mail.settle('plan', [53], 'responded');
    expect(mail.circuitOpen('notice')).toBe(true); // another path's answer says nothing about this one
    mail.settle('notice', [], 'responded');
    expect(mail.circuitOpen('notice')).toBe(false);
  });
});

describe('createSeatMailAdapter — ledger read errors retry soon (D10 database is locked)', () => {
  test('1s, 2s, 4s, 8s, then never beyond the 15s poll period; a good read resets', () => {
    const { mail } = fixture();
    expect([1, 2, 3, 4, 5, 6].map(() => mail.readFailed('notice'))).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
    mail.readOk('notice');
    expect(mail.readFailed('notice')).toBe(1_000);
  });
});

describe('createSeatMailAdapter — turn-life events (OBSERVE-TURN-LIFE)', () => {
  test('a duplicate, a failed settle and a read retry each leave one turn-life line with the mail:<id> correlation id', () => {
    const { mail, life } = fixture();
    mail.claim('plan', [61]);
    mail.claim('notice', [61]);
    mail.claim('notice', [62]);
    mail.settle('notice', [62], 'failed');
    mail.readFailed('notice');
    expect(life).toEqual([
      ['turn-life:mail-deduped', { eventId: 'mail:61', msgId: 61, path: 'notice', owner: 'plan' }],
      ['turn-life:mail-backoff', { path: 'notice', outcome: 'failed', eventIds: ['mail:62'], retry: [62], gaveUp: [],
        failures: 1, retryAt: 1_015_000, circuitOpen: false }],
      ['turn-life:mail-read-retry', { path: 'notice', readFailures: 1, inMs: 1_000 }],
    ]);
  });

  test('a throwing turn-life sink never changes the adapter\'s answer', () => {
    const mail = createSeatMailAdapter({ now: () => 0, turnLifeLog: () => { throw new Error('sink down'); } });
    mail.claim('plan', [1]);
    expect(mail.claim('notice', [1])).toEqual({ granted: [], duplicate: [1], waiting: [] });
  });
});

describe('mailTurnEvent', () => {
  test('one dedupe key per msgId; urgent mail ranks above ordinary mail', () => {
    expect(mailTurnEvent({ msgId: 89028, text: 'TC: 당신 칸', arrivedAt: 5, urgent: false }))
      .toEqual({ id: 'mail-89028', source: 'mail', dedupeKey: 'mail:89028', arrivedAt: 5, text: 'TC: 당신 칸' });
    expect(mailTurnEvent({ msgId: 1, text: 'x', arrivedAt: 5, urgent: true }).source).toBe('urgent-mail');
  });
});

describe('createSeatMailBusBridge — 자리 우편 → bus → 턴 종단 (INBOX-1E-A)', () => {
  function busFixture() {
    let at = 10_000;
    const logs: Array<[string, Record<string, unknown>]> = [];
    const bus = createTurnEventBus({ now: () => at, log: (event: string, data: Record<string, unknown>) => { logs.push([event, data]); } });
    const bridge = createSeatMailBusBridge({ bus, now: () => at });
    return { bus, bridge, logs, advance: (ms: number) => { at += ms; }, now: () => at };
  }

  test('1) 우편 도착 → bus enqueue(dedupeKey) → take()가 턴 시작과 1회 종단 → settle 영수', () => {
    const { bus, bridge, logs } = busFixture();
    bridge.arrive({ msgId: 501, text: 'TC: 칸', urgent: false }); // 우편 도착 → bus
    expect(bus.pending().map((event) => event.dedupeKey)).toEqual(['mail:501']); // dedupeKey 로 enqueue
    expect(logs.find(([name]) => name === 'turn-life:event-queued')?.[1]).toMatchObject({ eventId: 'mail-501' });
    bridge.turnStarted([501]); // 자리 턴 시작 → take()
    expect(bus.pending()).toEqual([]); // in-flight 로 이동
    expect(logs.filter(([name]) => name === 'turn-life:event-dequeued')).toHaveLength(1); // take 는 종단 1회
    bridge.turnEnded('responded'); // 턴 종료 → settle
    const acked = logs.filter(([name]) => name === 'turn-life:event-acked');
    expect(acked).toHaveLength(1);
    expect(acked[0][1]).toMatchObject({ eventId: 'mail-501', outcome: 'responded' }); // ack 영수
    bridge.turnStarted([501]); // 같은 우편이 다시 턴을 열지 않는다
    expect(bus.pending()).toEqual([]);
    expect(logs.filter(([name]) => name === 'turn-life:event-dequeued')).toHaveLength(1); // 종단은 1회로 닫힘
  });

  test('동시 도착 2건 · 중복 도착: dedupe 로 1건, 다른 턴의 우편은 bus 로 돌아간다', () => {
    const { bus, bridge } = busFixture();
    bridge.arrive({ msgId: 502, text: 'a', urgent: false });
    bridge.arrive({ msgId: 502, text: 'a', urgent: false }); // 같은 msgId 재도착
    expect(bus.pending()).toHaveLength(1); // dedupe
    bridge.arrive({ msgId: 999, text: '다른 턴 우편', urgent: false }); // 동시 도착한 다른 우편
    bridge.turnStarted([502]); // 502 의 턴이 시작 — 999 는 이 턴의 것이 아니다
    expect(bus.pending().map((event) => event.dedupeKey)).toEqual(['mail:999']); // 돌려보냄, 잃지 않는다
    bridge.turnEnded('responded');
    expect(bus.pending().map((event) => event.dedupeKey)).toEqual(['mail:999']); // 여전히 대기 — 502 턴이 건드리지 않음
  });

  test('2)+3) 동시 도착 2건의 정렬: queue deliveryOrder 한 곳이 결정 — bus 는 재판단하지 않는다', () => {
    const { bus, bridge } = busFixture();
    const queue = createNextTuiQueue({ now: () => 10_000 }); // 실제 queue — 유일한 정렬 경로
    bridge.arrive({ msgId: 601, text: '보통 우편', urgent: false }); // 먼저 도착
    bridge.arrive({ msgId: 602, text: '긴급 우편', urgent: true }); // 나중 도착, 기존 등급상 우선
    queue.enqueueNotice('보통 우편', 'seat-mail', { msgId: 601, occurredAt: 10_000 });
    queue.enqueueNotice('긴급 우편', 'seat-mail', { msgId: 602, occurredAt: 10_000, urgent: true });
    const first = queue.dequeue(); // 기존 등급 그대로: urgent 우편이 먼저
    if (first.kind !== 'submit') throw new Error(`expected submit, got ${first.kind}`);
    expect([first.msgId, first.text]).toEqual([602, '긴급 우편']);
    bridge.turnStarted([first.msgId!]); // queue 가 고른 턴만 take
    expect(bus.pending().map((event) => event.dedupeKey)).toEqual(['mail:601']); // 안 뽑힌 우편은 bus 에 대기
    bridge.turnEnded('responded');
    const second = queue.dequeue();
    if (second.kind !== 'submit') throw new Error(`expected submit, got ${second.kind}`);
    expect([second.msgId, second.text]).toEqual([601, '보통 우편']);
    bridge.turnStarted([601]);
    expect(bus.pending()).toEqual([]);
    bridge.turnEnded('responded');
  });

  test('4) 처리 실패 → ack(back-off): 우편은 bus 에서 백오프 뒤 다시 take 된다 (HEAD fc0c3cb 정책과 자연 연결)', () => {
    const { bus, bridge, logs, advance } = busFixture();
    bridge.arrive({ msgId: 701, text: 'x', urgent: false });
    bridge.turnStarted([701]);
    bridge.turnEnded('failed'); // 자리 턴 실패
    const acked = logs.filter(([name]) => name === 'turn-life:event-acked');
    expect(acked[acked.length - 1][1]).toMatchObject({ eventId: 'mail-701', outcome: 'failed' });
    expect(bus.pending()).toEqual([]); // 즉시 재주입 아님 — 백오프
    advance(999);
    expect(bus.pending()).toEqual([]);
    advance(1);
    expect(bus.pending().map((event) => event.id)).toEqual(['mail-701']); // 백오프 지나면 다시 대기
    bridge.turnStarted([701]); // 재시도 턴이 다시 take
    expect(bus.pending()).toEqual([]);
    bridge.turnEnded('responded');
    expect(logs.filter(([name]) => name === 'turn-life:event-acked')).toHaveLength(2); // failed → responded 2회 ack 관측
  });
});
