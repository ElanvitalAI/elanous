import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PushSubscriptionRecord } from '../web-push/subscriptions.js';
import { cleanName, explainNotice, NoticeDoor, quietMinutesLeft, type Happened, type NoticeAsk } from './notice-door.js';
import { noticePolicy } from './notice-policy.js';
import { trialDoor } from './trial-door.js';

const { road, looking, limits } = noticePolicy();
const NOON = Date.parse('2026-12-28T03:00:00Z'), MIDNIGHT = Date.parse('2026-12-28T15:00:00Z'); // 12:00 and 00:00 in Seoul
let dir = '', t: ReturnType<typeof trialDoor>, phones: Partial<PushSubscriptionRecord>[];
const open = (start = NOON) => { t?.close(); t = trialDoor(mkdtempSync(join(dir, 'd-')), { subscriptions: () => phones, start }); };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'notice-door-')); phones = [{ label: 'phone' }]; t = undefined as never; open(); });
afterEach(() => { t.close(); rmSync(dir, { recursive: true, force: true }); });
const answer: Happened = { key: 'chat:1', kind: 'answer_done', place: 'chat:1', url: '/app/chat/?session=1', name: '전시 포스터' };
const question: Happened = { key: 'approval:1', kind: 'approval', place: 'chat:1', url: '/app/chat/?session=1', name: '전시 포스터' };

test('later keeps the question waiting, rings once at 20:00 and refuses beyond 18:00', async () => {
  const eight = Date.parse('2026-12-28T11:00:00Z');
  const six = Date.parse('2026-12-28T09:00:00Z');
  t.door.happened({ ...question, key: 'evening' });
  t.door.happened({ ...question, key: 'expires', deadline: six });
  expect(t.door.later('expires', eight)).toBe(false);
  expect(t.door.later('evening', eight)).toBe(true);
  expect(t.door.waiting()).toBe(1);
  expect(t.door.list().map(row => row.key)).toContain('evening');
  t.door.over('expires');
  await t.pass(eight - NOON - 1);
  expect(t.sent).toHaveLength(0);
  await t.pass(1);
  expect(t.sent.map(one => one.payload.tag)).toEqual(['evening']);
  await t.pass(60_000);
  expect(t.sent.map(one => one.payload.tag)).toEqual(['evening']);
  expect(t.door.waiting()).toBe(1);
  expect(t.door.ledger.get('evening')?.over_at).toBeNull();
});

test('a failed in-flight delivery cannot cancel a later request', async () => {
  let entered!: () => void, release!: () => void;
  const inFlight = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  t.close();
  t = trialDoor(mkdtempSync(join(dir, 'later-race-')), { subscriptions: () => phones, start: NOON,
    push: async () => { entered(); await wait; return { delivered: 0, errors: [] }; } });
  t.door.happened(question);
  const round = t.pass();
  await inFlight;
  expect(t.door.later(question.key, NOON + 3_600_000)).toBe(true);
  release();
  await round;
  expect(t.door.ledger.get(question.key)).toMatchObject({ step: 'later', due: NOON + 3_600_000 });
  expect(t.door.waiting()).toBe(0);
});

test('a repeated event does not wake a snoozed question and a missed return cannot ring after expiry', async () => {
  t.door.happened({ ...question, deadline: NOON + 120_000 });
  expect(t.door.later(question.key, NOON + 60_000)).toBe(true);
  t.door.happened({ ...question, deadline: NOON + 120_000 });
  expect(t.door.waiting()).toBe(0);
  await t.pass(120_000);
  expect(t.sent).toHaveLength(0);
  expect(t.door.list().find(row => row.key === question.key)?.over).toBe(false);
});

test('a later return during phone night waits for morning', async () => {
  t.door.ledger.saveSettings({ ...t.door.settings(), quiet: { on: true, from: '00:00', to: '23:59' } });
  t.door.happened(question);
  expect(t.door.later(question.key, NOON + 60_000)).toBe(true);
  await t.pass(60_000);
  expect(t.sent).toHaveLength(0);
  expect(t.door.ledger.get(question.key)?.step).toBe('held');
  expect(t.door.waiting()).toBe(1);
});

test('an approval with no surviving answer listener is closed on restart', async () => {
  const shared = mkdtempSync(join(dir, 'restart-'));
  const first = trialDoor(shared, { subscriptions: () => phones, start: NOON });
  first.door.happened(question);
  expect(first.door.later(question.key, NOON + 60_000)).toBe(true);
  first.close();
  const second = trialDoor(shared, { subscriptions: () => phones, start: NOON });
  try {
    expect(second.door.waiting()).toBe(0);
    expect(second.door.ledger.get(question.key)?.over_why).toBe('restarted');
    await second.pass(60_000);
    expect(second.sent).toHaveLength(0);
  } finally { second.close(); }
});

test('an interrupted later claim remains due for recovery', async () => {
  t.door.happened(question);
  expect(t.door.later(question.key, NOON + 60_000)).toBe(true);
  expect(t.door.ledger.claimLater(question.key, NOON + 60_000, road.claim_ms)).toBe(true);
  await t.pass(60_000 + road.claim_ms);
  expect(t.sent.map(one => one.payload.tag)).toEqual([question.key]);
  expect(t.door.ledger.get(question.key)?.over_at).toBeNull();
});

test('a recovered later claim does not ring after its expiry', async () => {
  t.door.happened({ ...question, deadline: NOON + 60_000 + road.claim_ms });
  expect(t.door.later(question.key, NOON + 60_000)).toBe(true);
  expect(t.door.ledger.claimLater(question.key, NOON + 60_000, road.claim_ms)).toBe(true);
  await t.pass(60_000 + road.claim_ms);
  expect(t.sent).toEqual([]);
});

test('two doors sharing the ledger claim a later return once', async () => {
  const shared = mkdtempSync(join(dir, 'shared-'));
  const first = trialDoor(shared, { subscriptions: () => phones, start: NOON });
  const second = trialDoor(shared, { subscriptions: () => phones, start: NOON });
  try {
    first.door.happened(question);
    expect(first.door.later(question.key, NOON + 60_000)).toBe(true);
    await Promise.all([first.pass(60_000), second.pass(60_000)]);
    expect(first.sent.length + second.sent.length).toBe(1);
    expect(first.door.waiting()).toBe(1);
  } finally { first.close(); second.close(); }
});

test('repeated events after return cannot reset the three-snooze limit', async () => {
  t.door.happened(question);
  for (let i = 0; i < 3; i++) {
    expect(t.door.later(question.key, NOON + (i + 1) * 60_000)).toBe(true);
    await t.pass(60_000);
    t.door.happened(question);
  }
  expect(t.door.later(question.key, NOON + 4 * 60_000)).toBe(false);
});

test('a new question using the same key gets a fresh snooze limit even at the same time', async () => {
  t.door.happened(question);
  expect(t.door.later(question.key, NOON + 60_000)).toBe(true);
  t.door.over(question.key);
  t.door.happened(question);
  expect(t.door.list().find(item => item.key === question.key)?.laterCount).toBe(0);
  expect(t.door.later(question.key, NOON + 60_000)).toBe(true);
});

test('a question accepts no more than three later requests', async () => {
  t.door.happened(question);
  for (let i = 0; i < 3; i++) {
    expect(t.door.later(question.key, NOON + (i + 1) * 60_000)).toBe(true);
    await t.pass(60_000);
  }
  expect(t.door.later(question.key, NOON + 4 * 60_000)).toBe(false);
});

test('nobody at a computer: the phone is called once, with the kind of thing and never the name', async () => {
  t.door.happened(answer); t.door.happened({ ...answer, kind: 'schedule_done' });
  await t.pass(); await t.pass(road.follow_ms);
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.payload.title).toBe('자동 실행이 끝났어요');
  expect(JSON.stringify(t.sent)).not.toContain('포스터');
});

test('somebody reading that chat is not called; an answer after their window closed is', async () => {
  t.beat({ places: ['chat:1'] });
  t.door.happened(answer);
  await t.pass();
  t.beat({ places: ['chat:1'] });
  await t.pass(looking.stays_ms);
  expect(t.sent).toEqual([]);
  t.beat({ places: ['chat:1'] });
  await t.pass(1);
  t.door.happened(answer); // and nothing more is heard from the page
  await t.pass(); await t.pass(looking.stays_ms); await t.pass(road.claim_ms);
  expect(t.sent).toHaveLength(1);
});

test('at the computer the computer shows it, on the page or as a notice, and the phone stays quiet', async () => {
  t.beat({ front: false });
  t.door.happened(answer);
  await t.pass();
  expect(t.beat({ page: 'other', device: 'second', idleMs: 60_000, front: false }).show).toEqual([]);
  expect(t.beat({ front: false }).show).toMatchObject([{ key: 'chat:1', name: '전시 포스터', over: false }]);
  expect(t.beat({ front: false }).show).toEqual([]);
  await t.pass(road.claim_ms); await t.pass(road.follow_ms);
  expect(t.sent).toEqual([]);
});

test('a computer that may not show notices and is not in front leaves it to the phone', async () => {
  t.beat({ front: false, can: false });
  t.door.happened(answer);
  await t.pass();
  expect(t.sent).toHaveLength(1);
});

test('a question shown on the computer follows the person to the phone once, and is taken back there when it is answered', async () => {
  t.beat({ front: false });
  t.door.happened(question);
  await t.pass();
  expect(t.beat({ front: false }).show).toHaveLength(1);
  await t.pass(road.follow_ms + looking.hands_off_ms); await t.pass(road.follow_ms);
  expect(t.sent.map(one => one.payload.title)).toEqual(['허락을 기다려요']);
  t.door.over(question.key);
  expect(t.sent.at(-1)!.payload).toMatchObject({ title: '결정이 끝났어요', tag: question.key, data: { silent: true } });
  expect(t.beat().over).toEqual([question.key]);
});

test('an answer on another device clears the notice even while a phone is in use', async () => {
  t.door.happened({ ...question, only: 'phone' });
  await t.pass();
  expect(t.sent).toHaveLength(1);
  t.beat({ device: 'phone', kind: 'phone', front: true });
  t.door.over(question.key, 'answered', 'mac');
  expect(t.door.waiting()).toBe(0);
  expect(t.sent.map(one => one.payload.data?.silent === true)).toEqual([false, true]);
  expect(t.beat({ device: 'other', front: true }).over).toContain(question.key);
});

test('an answer during phone delivery cannot leave a late waiting notice', async () => {
  let release!: () => void;
  let entered!: () => void;
  const inFlight = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  t.close();
  t = trialDoor(mkdtempSync(join(dir, 'race-')), { subscriptions: () => phones, start: NOON,
    push: async (_records, payload) => { if (payload.data?.silent !== true) { entered(); await wait; } } });
  t.door.happened({ ...question, only: 'phone' });
  const round = t.pass();
  await inFlight;
  t.door.over(question.key);
  release();
  await round;
  expect(t.door.waiting()).toBe(0);
  expect(t.door.ledger.get(question.key)?.step).toBe('done');
  expect(t.sent.map(one => one.payload.data?.silent === true)).toEqual([false, true, true]);
  await t.pass(road.follow_ms);
  expect(t.sent).toHaveLength(3);
});

test('the list has what waits first; one press answers only what can be taken back; an answered question is gone', () => {
  const said: boolean[] = [];
  t.door.happened({ ...question, answer: yes => said.push(yes) });
  t.door.happened({ ...question, key: 'approval:2' });
  t.door.happened({ ...answer, key: 'chat:2', place: 'chat:2' });
  expect(t.door.list().map(one => [one.key, one.waits, one.answers]).sort()).toEqual([['approval:1', true, true], ['approval:2', true, false], ['chat:2', false, false]]);
  expect(t.door.list().at(-1)!.key).toBe('chat:2');
  expect(t.door.waiting()).toBe(2);
  expect(t.door.answer('approval:2', true)).toBe(false);
  expect(t.door.answer('approval:1', true)).toBe(true);
  expect(t.door.answer('approval:1', false)).toBe(false);
  expect(said).toEqual([true]);
  expect(t.door.list().map(one => one.key).sort()).toEqual(['approval:2', 'chat:2']);
  t.door.clear();
  expect(t.door.list().map(one => one.key)).toEqual(['approval:2']);
});

test('answered notice history ignores a second press and expires at 180 days', async () => {
  const said: boolean[] = [];
  t.door.happened({ ...question, answer: yes => said.push(yes) });
  expect(t.door.answer(question.key, false)).toBe(true);
  expect(t.door.answer(question.key, true)).toBe(false);
  expect(said).toEqual([false]);
  expect(t.door.keptAnswers()).toEqual([{ at: NOON, title: '전시 포스터', answer: 'no', device: null, fingerprint: null, outcome: null }]);
  await t.pass(180 * 24 * 60 * 60 * 1000 - 1);
  expect(t.door.keptAnswers()).toHaveLength(1);
  await t.pass(1);
  expect(t.door.keptAnswers()).toEqual([]);
});

test('the quiet hours keep what ended for one line in the morning; what is due before the morning rings; a hand on a device is awake', async () => {
  open(MIDNIGHT);
  t.door.ledger.saveSettings({ computer: true, phone: true });
  t.beat({ idleMs: looking.hands_off_ms }); // the person's time zone is known, nobody is there
  t.door.happened(answer); t.door.happened({ ...answer, key: 'chat:2' });
  t.door.happened({ ...question, key: 'decision-1', kind: 'decision' });
  await t.pass();
  expect(t.sent).toEqual([]);
  t.door.happened({ ...question, key: 'decision-2', kind: 'decision', deadline: MIDNIGHT + 3_600_000 });
  await t.pass();
  expect(t.sent.map(one => one.payload.tag)).toEqual(['decision-2']);
  await t.pass(8 * 3_600_000);
  expect(t.sent.at(-1)!.payload.tag).toBe('decision-1'); // one notice for the night, and a question goes before what ended
  await t.pass(60_000);
  expect(t.sent).toHaveLength(2);
  open(MIDNIGHT);
  t.door.ledger.saveSettings({ computer: true, phone: true });
  t.beat(); t.door.happened(answer);
  await t.pass();
  expect(t.beat().show).toHaveLength(1);
});

test('too many in an hour become one line, and a question still rings', async () => {
  for (let i = 0; i < limits.soon_per_hour + 3; i++) { t.door.happened({ ...answer, key: `chat:${i}` }); await t.pass(); }
  expect(t.sent).toHaveLength(limits.soon_per_hour + 1);
  expect(t.sent.at(-1)!.payload.title).toBe('끝난 일이 여럿 있어요');
  t.door.happened(question); await t.pass();
  expect(t.sent.at(-1)!.payload.title).toBe('허락을 기다려요');
});

test('phones are called before the browser of a computer; switched off is off', async () => {
  phones = [{ label: 'laptop', kind: 'computer' }, { label: 'phone', kind: 'phone' }];
  t.door.happened(answer); await t.pass();
  expect(t.sent[0]!.to).toEqual(['phone']);
  phones = [{ label: 'laptop', kind: 'computer' }];
  t.door.happened(answer); await t.pass();
  expect(t.sent[1]!.to).toEqual(['laptop']);
  t.door.ledger.saveSettings({ computer: true, phone: false });
  t.door.happened(answer); await t.pass();
  expect(t.sent).toHaveLength(2);
});

test('turning phone notices off also suppresses a later question withdrawal', async () => {
  t.door.happened(question); await t.pass();
  expect(t.sent).toHaveLength(1);
  t.door.ledger.saveSettings({ ...t.door.settings(), phone: false });
  t.door.happened({ ...answer, key: 'off-event' }); await t.pass();
  expect(t.door.list().map(row => row.key)).toContain('off-event');
  t.door.over(question.key);
  await Promise.resolve();
  expect(t.sent).toHaveLength(1);
});

test('opening the place ends what merely ended, never a question; an approval of before a restart is over', () => {
  t.door.happened(question); t.door.happened(answer);
  expect(t.beat({ places: ['chat:1'], idleMs: looking.hands_off_ms }).over).toEqual([]);
  expect(t.beat({ places: ['chat:1'] }).over).toEqual(['chat:1']);
  expect(t.door.waiting()).toBe(1);
});

test('of what only the phone is called for, just a question of the owner that ends before morning rings at night, once', async () => {
  open(MIDNIGHT);
  t.door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
  t.beat({ zone: 'Asia/Seoul' });
  const asks = (key: string, kind: string, hours?: number) => t.door.happened({ ...question, key, kind, only: 'phone', ...(hours === undefined ? {} : { deadline: MIDNIGHT + hours * 3_600_000 }) });
  asks('ends', 'owner_decision', 1); asks('later', 'owner_decision', 9); asks('open', 'owner_decision'); asks('gone', 'owner_decision', -1); asks('rule', 'event_rule_asks', 1);
  await t.pass(); await t.pass(60_000);
  expect(t.sent.map(one => one.payload.tag)).toEqual(['ends']);
  await t.pass(8 * 3_600_000);
  expect(t.sent.map(one => one.payload.tag).sort()).toEqual(['ends', 'gone', 'later', 'open', 'rule']);
});

test('a name keeps no secret and no account number, and the quiet hours end where the person is', () => {
  expect(cleanName('이체 110-222-333333 확인\n둘째 줄')).toBe('이체 … 확인 둘째 줄');
  const quiet = { on: true, from: '23:00', to: '08:00' };
  expect(quietMinutesLeft(quiet, 'Asia/Seoul', MIDNIGHT)).toBe(480);
  expect(quietMinutesLeft(quiet, 'Europe/Paris', MIDNIGHT)).toBe(0);
});

test('a question that was open before a phone was there goes to it once; what merely ended does not', async () => {
  phones = [];
  t.door.happened(question); t.door.happened({ ...question, key: 'decision-1', kind: 'decision_later' }); t.door.happened({ ...answer, key: 'chat:2' });
  t.door.happened({ ...question, key: 'approval:2' }); t.door.over('approval:2');
  await t.pass(); await t.pass(3_600_000);
  expect(t.sent).toEqual([]);
  phones = [{ label: 'phone' }];
  t.beat(); await t.pass(1);
  expect(t.sent).toEqual([]); // the person is at the computer
  await t.pass(looking.hands_off_ms); await t.pass(1); await t.pass(road.follow_ms);
  expect(t.sent.map(one => one.payload.tag).sort()).toEqual(['approval:1', 'decision-1']);
});

test('switched on again after a while: the most pressing first, no more in an hour than the limit, and each once', async () => {
  t.door.ledger.saveSettings({ ...t.door.settings(), phone: false });
  const many = limits.soon_per_hour + 2;
  for (let i = 0; i < many; i++) t.door.happened({ ...question, key: `decision-${i}`, kind: 'decision', ...(i === 0 ? { deadline: NOON + 86_400_000 } : {}) });
  await t.pass(); await t.pass(3_600_000);
  t.door.ledger.saveSettings({ ...t.door.settings(), phone: true });
  await t.pass(1); await t.pass(1);
  expect(t.sent).toHaveLength(limits.soon_per_hour);
  expect(t.sent[0]!.payload.tag).toBe('decision-0');
  await t.pass(3_600_001); await t.pass(3_600_001);
  expect(new Set(t.sent.map(one => one.payload.tag)).size).toBe(many);
  expect(t.sent).toHaveLength(many);
});

test('a question no phone took is tried again later; one that only a computer\'s browser got still goes to the phone', async () => {
  let delivered = 0;
  t.close();
  t = trialDoor(mkdtempSync(join(dir, 'd-')), { subscriptions: () => phones, start: NOON, push: async () => ({ delivered }) });
  t.door.happened(question); await t.pass(); await t.pass(1);
  expect(t.sent).toHaveLength(1);
  delivered = 1;
  await t.pass(road.follow_ms); await t.pass(road.follow_ms);
  expect(t.sent).toHaveLength(2);
  phones = [{ label: 'laptop', kind: 'computer' }];
  t.door.happened({ ...question, key: 'approval:2' }); await t.pass(); await t.pass(1);
  phones.push({ label: 'phone', kind: 'phone' });
  await t.pass(1); await t.pass(road.follow_ms);
  expect(t.sent.slice(2).map(one => one.to)).toEqual([['laptop'], ['phone']]);
});

test('an old question stays in the list above any number of newer things', async () => {
  t.door.happened(question); await t.pass(60_000);
  for (let i = 0; i < limits.list_max + 5; i++) t.door.happened({ ...answer, key: `chat:${i}` });
  expect(t.door.list()).toHaveLength(limits.list_max);
  expect(t.door.list()[0]!.key).toBe(question.key);
});

test('the questions of a night ring once in the morning, and that one is taken back with the last answer', async () => {
  const night = async (): Promise<void> => {
    open(MIDNIGHT); t.door.ledger.saveSettings({ computer: true, phone: true });
    t.beat({ idleMs: looking.hands_off_ms });
    for (const key of ['decision-1', 'decision-2', 'decision-3']) t.door.happened({ ...question, key, kind: 'decision_later', place: key });
    t.door.happened(answer);
    await t.pass(); await t.pass(7 * 3_600_000);
    expect(t.sent).toEqual([]);
  };
  await night();
  await t.pass(3_600_000); await t.pass(60_000);
  expect(t.sent.map(one => one.payload)).toMatchObject([{ title: '물음이 기다려요', body: '밤사이 물음 3개가 기다려요.', url: '/app/?notices=open' }]);
  expect(t.door.list().filter(one => one.waits)).toHaveLength(3);
  t.door.over('decision-1'); t.door.over('decision-2');
  expect(t.sent).toHaveLength(1);
  t.door.over('decision-3');
  expect(t.sent.slice(1).map(one => one.payload)).toMatchObject([{ tag: 'morning_waits', data: { silent: true } }]);

  await night(); // read in the list before the morning
  t.beat({ places: ['notices'] });
  await t.pass(3_600_000); await t.pass(60_000);
  expect(t.sent.map(one => one.payload.tag)).toEqual(['chat:1']);

  await night(); // at the computer when the quiet hours end: the bell is in sight, only what ended is said
  await t.pass(3_540_000); t.beat(); await t.pass(60_000);
  expect(t.beat().show.map(one => one.key)).toEqual(['chat:1']);
  await t.pass(road.follow_ms + looking.hands_off_ms); await t.pass(60_000);
  expect(t.sent).toEqual([]);
});

test('a question shown on the computer just before the quiet hours does not ring the phone in them', async () => {
  open(MIDNIGHT - 3_600_000 - 60_000); // 22:59
  t.door.ledger.saveSettings({ computer: true, phone: true });
  t.beat({ front: false }); t.door.happened(question); await t.pass();
  expect(t.beat({ front: false }).show).toHaveLength(1);
  await t.pass(road.follow_ms + looking.hands_off_ms); await t.pass(road.follow_ms);
  expect(t.sent).toEqual([]);
  await t.pass(9 * 3_600_000); await t.pass(60_000);
  expect(t.sent.map(one => one.payload.tag)).toEqual([question.key]);
});

test('the page is told when it is quiet, also while somebody is awake at the computer', () => {
  const on = () => t.door.ledger.saveSettings({ computer: true, phone: true, quiet: { ...noticePolicy().quiet, on: true } });
  on();
  expect(t.beat({}).quiet).toBe(false);
  open(MIDNIGHT);
  expect(t.beat({}).quiet).toBe(false); // the person switched the quiet hours off
  on();
  expect(t.beat({}).quiet).toBe(true);
  expect(t.beat({ zone: 'America/New_York' }).quiet).toBe(false);
});

test('the night is counted where the phone is, also after a restart, and saving the settings keeps the zone', async () => {
  open(MIDNIGHT - 90 * 60_000); // 22:30 in Seoul, 00:30 in Sydney
  let at = MIDNIGHT - 89 * 60_000;
  const door = () => new NoticeDoor(t.door.ledger, { now: () => at, subscriptions: () => phones as PushSubscriptionRecord[], push: async () => { rang++; } });
  let rang = 0;
  expect(t.door.phoneIn('Sydney Harbour')).toBe(false);
  expect(t.door.phoneIn('Australia/Sydney')).toBe(true);
  t.door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
  t.beat(); // somebody is at a computer in Seoul
  t.door.happened({ ...question, kind: 'event_rule_asks', only: 'phone' });
  const next = door();
  await next.tick();
  expect([rang, next.settings().phoneZone, t.door.ledger.get(question.key)!.step]).toEqual([0, 'Australia/Sydney', 'held-phone']);
  next.phoneIn('Asia/Seoul'); at += 60_000;
  await next.tick();
  expect(rang).toBe(1);
});

test('the step that waits travels inside the locked part, and is gone with the question', async () => {
  const ask = { graphId: 'g', runId: 'r', nodeId: 'n', since: 's', irreversible: false };
  t.door.happened({ ...question, ask });
  await t.pass();
  expect(t.sent[0]!.payload.data).toMatchObject({ kind: 'approval', ask });
  t.door.over(question.key);
  expect(t.sent.at(-1)!.payload.data).toEqual({ silent: true, kind: 'approval' });
});

test('phone payloads omit question words while keeping the answerable step', async () => {
  const step = { graphId: 'g', runId: 'r', nodeId: 'n', since: 's' }, words = '오늘 일을 정리해 줘 · 할까요?';
  const app = [{ label: 'phone', subscription: { endpoint: `iphone:${'a'.repeat(32)}`, keys: { p256dh: '', auth: '' } } }];
  const sent = async (ask: NoticeAsk, to: Partial<PushSubscriptionRecord>[] = [{ label: 'phone' }]) => {
    phones = to; open();
    t.door.happened({ ...question, ask }); await t.pass();
    return t.sent[0]!.payload.data?.ask;
  };
  expect(await sent({ ...step, irreversible: false, words, question: 'Dear friend, private letter' } as NoticeAsk, app)).toEqual({ ...step, irreversible: false });
  expect(await sent({ ...step, irreversible: false, words }, app)).toEqual({ ...step, irreversible: false, words: '오늘 일을 정리해 줘 · 할까요?' });
  expect(await sent({ ...step, irreversible: false, words: '새 문서를 분류해 줘 · 할까요?' }, app)).toEqual({ ...step, irreversible: false, words: '새 문서를 분류해 줘 · 할까요?' });
  expect(await sent({ ...step, irreversible: false, words: '  Sort  the\nnew documents  ' }, app)).toEqual({ ...step, irreversible: false, words: 'Sort the new documents' });
  expect(await sent({ ...step, irreversible: false, words: '' }, app)).toEqual({ ...step, irreversible: false });
  expect(await sent({ ...step, irreversible: false, words })).toEqual({ ...step, irreversible: false }); // a browser
  expect(await sent({ ...step, irreversible: true, words }, app)).toEqual({ ...step, irreversible: true });
  expect(await sent({ ...step, irreversible: false, words: '민지에게 메일을 보내 줘 · 할까요?' }, app)).toEqual({ ...step, irreversible: false });
});

test('what no phone took is sent again until it is old, and what this computer keeps to itself does not count', async () => {
  let took = 0, at = NOON;
  const rang: string[] = [], result: Happened = { key: 'exec-1', kind: 'event_rule_result', place: 'event-rule:1', url: '/app/automations/?rule=1', name: '하루 정리', only: 'phone' };
  const door = new NoticeDoor(t.door.ledger, { now: () => at, subscriptions: () => phones as PushSubscriptionRecord[],
    push: async (_, payload) => { rang.push(payload.kind!); const quiet = payload.kind === 'task_done' ? 1 : 0; return { attempted: 1, delivered: quiet || took, quiet, removed: 0, errors: [] }; } });
  const pass = async (ms: number) => { at += ms; await door.tick(); };
  for (let i = 0; i <= limits.soon_per_hour; i++) { door.happened({ ...answer, key: `task:${i}`, kind: 'task_done', place: `task:${i}` }); await pass(road.settle_ms); }
  rang.length = 0;
  door.happened(result); await pass(road.settle_ms);
  expect(rang).toEqual(['event_rule_result']);
  for (let past = 0; past <= road.again_for_ms + road.again_ms; past += road.again_ms) await pass(road.again_ms);
  const tries = rang.length;
  expect(tries).toBeGreaterThan(2);
  took = 1; await pass(road.again_ms); await pass(road.again_ms);
  expect(rang).toHaveLength(tries); // too old: it stands in the list and in the app
  expect(door.lines().map(one => one.key)).toEqual(['exec-1']);
  door.opened('exec-1');
  expect(door.lines()).toEqual([]);
});

test('records called, Apple accepted/refused, opened, answered device, late second device, and explains without leaking question text', async () => {
  let at = NOON;
  let pushMode: 'taken' | 'refused' | 'sensitive' = 'taken';
  const door = new NoticeDoor(t.door.ledger, {
    now: () => at,
    subscriptions: () => phones as PushSubscriptionRecord[],
    push: async () => pushMode === 'taken'
      ? { attempted: 1, delivered: 1, quiet: 0, removed: 0, errors: [] }
      : { attempted: 1, delivered: 0, quiet: 0, removed: 0, errors: [{ id: 'p1', reason: pushMode === 'refused' ? 'BadDeviceToken' : 'Secret Board Vote 99' }] },
  });
  const pass = async (ms: number) => { at += ms; await door.tick(); };

  // 1. Taken by Apple, opened, answered by device A, late answer by device B
  const secretTitle = 'Secret Board Vote 99';
  door.happened({ key: 'q-taken', kind: 'approval', place: 'chat:1', url: '/app/chat/?session=1', name: secretTitle, answer: () => {} });
  await pass(road.settle_ms);
  const afterCall = t.door.ledger.get('q-taken')!;
  expect(afterCall.called_at).toBe(NOON + road.settle_ms);
  expect(afterCall.apple_at).toBe(NOON + road.settle_ms);
  expect(afterCall.apple_why).toBe('taken');

  at += 5_000;
  door.opened('q-taken');
  at += 3_000;
  expect(door.answer('q-taken', true, 'iPhone-A')).toBe(true);
  at += 1_000;
  expect(door.answer('q-taken', true, 'iPhone-B')).toBe(false);

  const takenRow = t.door.ledger.get('q-taken')!;
  expect(takenRow.opened_at).toBe(NOON + road.settle_ms + 5_000);
  expect(takenRow.over_at).toBe(NOON + road.settle_ms + 8_000);
  expect(takenRow.answered_device).toBe('iPhone-A');
  expect(takenRow.late_at).toBe(NOON + road.settle_ms + 9_000);
  expect(takenRow.late_device).toBe('iPhone-B');

  const takenText = explainNotice(takenRow);
  expect(takenText.split('\n')[0]).toContain('Apple accepted');
  expect(takenText.split('\n')[0]).toContain('does not confirm delivery');
  expect(takenText.split('\n')[0]).toContain('iOS Focus cannot be seen');
  expect(takenText).toContain('on iPhone-A');
  expect(takenText).toContain('on iPhone-B (ignored; already answered)');
  expect(takenText).not.toContain(secretTitle);

  // 2. Refused by Apple
  pushMode = 'refused';
  door.happened({ key: 'q-refused', kind: 'approval', place: 'chat:2', url: '/app/chat/?session=2', name: secretTitle });
  await pass(road.settle_ms);
  const refusedText = explainNotice(t.door.ledger.get('q-refused')!);
  expect(refusedText.split('\n')[0]).toContain('Refused by Apple: BadDeviceToken');
  expect(refusedText).not.toContain(secretTitle);
  pushMode = 'sensitive';
  door.happened({ key: 'q-sensitive', kind: 'approval', place: 'chat:2', url: '/app/chat/?session=2', name: secretTitle });
  await pass(road.settle_ms);
  expect(t.door.ledger.get('q-sensitive')?.apple_why).toBe('push-refused');
  expect(explainNotice(t.door.ledger.get('q-sensitive')!)).not.toContain(secretTitle);

  // 3. Night-time (quiet hours)
  at = MIDNIGHT;
  door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
  door.phoneIn('Asia/Seoul');
  door.happened({ key: 'q-night', kind: 'decision', place: 'decision', url: '/app/home/', name: secretTitle });
  await pass(road.settle_ms);
  const nightText = explainNotice(t.door.ledger.get('q-night')!);
  expect(nightText.split('\n')[0]).toContain('Quiet hours:');
  expect(nightText).toContain('called: never');
  expect(nightText).not.toContain(secretTitle);

  // 4. Never called (still settling)
  door.happened({ key: 'q-never', kind: 'approval', place: 'chat:3', url: '/app/chat/?session=3', name: secretTitle });
  const neverText = explainNotice(t.door.ledger.get('q-never')!);
  expect(neverText.split('\n')[0]).toContain('Not called:');
  expect(neverText).toContain('called: never');
  expect(neverText).not.toContain(secretTitle);

  // 5. No phone registered
  at = NOON;
  phones = [];
  door.happened({ key: 'q-nophone', kind: 'approval', place: 'chat:4', url: '/app/chat/?session=4', name: secretTitle, only: 'phone' });
  await pass(road.settle_ms);
  const noPhoneText = explainNotice(t.door.ledger.get('q-nophone')!);
  expect(noPhoneText.split('\n')[0]).toContain('No phone:');
  expect(noPhoneText).not.toContain(secretTitle);
});

test('each service reply is recorded in one ledger update', async () => {
  let at = NOON;
  let result = { attempted: 1, delivered: 1, quiet: 0, removed: 0, errors: [] as { id: string; reason: string }[] };
  const writes: string[] = [];
  const set = t.door.ledger.set.bind(t.door.ledger);
  t.door.ledger.set = (key, change) => { if (change.apple_at !== undefined) writes.push(key); set(key, change); };
  const door = new NoticeDoor(t.door.ledger, { now: () => at, subscriptions: () => phones as PushSubscriptionRecord[], push: async () => result });
  for (const [key, delivered, quiet, reason] of [['accepted', 1, 0, 'taken'], ['quiet', 1, 1, 'quiet'], ['refused', 0, 0, 'refused']] as const) {
    result = { attempted: 1, delivered, quiet, removed: 0, errors: [] };
    door.happened({ ...question, key, only: 'phone' });
    at += road.settle_ms;
    await door.tick();
    expect(writes.filter(item => item === key)).toEqual([key]);
    expect(door.ledger.get(key)?.apple_why).toBe(reason);
  }
});

test('records the service reply even when the answer wins while the push is in flight', async () => {
  let at = NOON;
  let release!: (value: { attempted: number; delivered: number; quiet: number; removed: number; errors: never[] }) => void;
  let started!: () => void;
  const pushing = new Promise<void>(resolve => { started = resolve; });
  const door = new NoticeDoor(t.door.ledger, {
    now: () => at,
    subscriptions: () => phones as PushSubscriptionRecord[],
    push: async (_records, payload) => {
      if (payload.kind === 'decision_over') return { attempted: 1, delivered: 1, quiet: 0, removed: 0, errors: [] };
      started(); return new Promise(resolve => { release = resolve; });
    },
  });
  door.happened({ ...question, key: 'race', answer: () => {} });
  at += road.settle_ms;
  const tick = door.tick();
  await pushing;
  expect(door.answer('race', true, 'phone-a')).toBe(true);
  at += 1; // not-policy: distinguish the service reply from the answer in this test
  release({ attempted: 1, delivered: 1, quiet: 0, removed: 0, errors: [] });
  await tick;
  const row = door.ledger.get('race')!;
  expect(row.apple_at).toBe(at);
  expect(row.apple_why).toBe('taken');
  expect(row.answered_device).toBe('phone-a');
});
