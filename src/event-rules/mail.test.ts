import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventRuleStore } from './store.js';
import { lookAtMail } from './mail.js';

test('mail IDs do not duplicate between competing stores and off rules do not take mail', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-rule-'));
  const one = new EventRuleStore(dir), two = new EventRuleStore(dir);
  try {
    const { rule } = one.add({ name: 'Parcel', trigger: 'mail', action: 'notify', fields: ['date'], mailConnection: 'a', mailSender: 'a@example.test', mailSubject: 'parcel', mailPatterns: { date: 'date:' } });
    one.tried(rule.id); one.switch(rule.id, true);
    expect(one.takeMail(rule, 'a\0m1', { date: 'today' })).toBe(true);
    expect(two.takeMail(rule, 'a\0m1', { date: 'tomorrow' })).toBe(false);
    expect(two.records().map(e => e.fields)).toEqual([{ date: 'today' }]);
    one.switch(rule.id, false);
    expect(two.takeMail(rule, 'a\0m2', {})).toBe(false);
  } finally { one.close(); two.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a failed look is reported and repeated, one torn mail holds back no other, and only what comes after the switch counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-rule-')); let now = 1_000_000, broken = '', wake = 0; const asked: number[] = [];
  const store = new EventRuleStore(dir, () => now), taken = () => store.records().map(e => e.fields.date).sort();
  try {
    const { rule } = store.add({ name: 'Parcel', trigger: 'mail', action: 'notify', fields: ['date'], mailConnection: 'a', mailSender: 'a@example.test', mailSubject: '택배', mailPatterns: { date: 'date:' } });
    store.tried(rule.id); store.switch(rule.id, true);
    const head = (id: string, at: number, subject = '택배가 왔어요') => ({ id, at, subject, sender: 'a@example.test', proven: id !== 'forged' });
    let heads = [head('old', now - 1), head('m1', now + 1), head('m2', now + 2), head('m3', now + 3, '새 소식')];
    const mail = { from: async (_box: string, _who: string, since: number) => { asked.push(since); if (broken === 'all') throw new Error('private'); return heads; }, body: async (_box: string, id: string) => { if (id === broken) throw new Error('private'); return id === 'm9' ? null : `date: ${id}`; }, name: async () => 'me' };
    const look = () => lookAtMail(store, mail, () => wake++);
    now += 10; broken = 'm1'; await look(); expect([taken(), wake, store.mailSince(rule.id)]).toEqual([['m2'], 1, now]);
    const since = now; now += 10; broken = 'all'; await look(); expect(store.mailSince(rule.id)).toBe(since);
    broken = ''; await look(); expect([taken(), store.mailSince(rule.id)]).toEqual([['m1', 'm2'], null]);
    now += 3_600_000; heads = [head('m9', now)]; await look(); expect([taken(), store.mailSince(rule.id)]).toEqual([['m1', 'm2'], null]); // gone
    now += 3_600_000; await look(); expect(asked.at(-1)).toBe(now - 3_600_000 - 15 * 60_000);
    expect(store.mailDoubt(rule.id)).toBe(null); heads = [head('forged', now)]; await look(); expect([taken(), store.mailSince(rule.id), store.mailDoubt(rule.id)]).toEqual([['m1', 'm2'], null, now]);
    store.switch(rule.id, false); now += 1_000; store.switch(rule.id, true); await look(); expect(asked.at(-1)).toBe(now);
    store.end(rule.id); expect(store.mailWindow(rule.id).on).toBe(now);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a joined mailbox stays; joined again it takes its new key, and its rules with it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-rule-')), store = new EventRuleStore(dir);
  try {
    expect([store.addMailbox('gmail:1', 'me@example.test'), store.addMailbox('gmail:x', 'work@example.test')]).toEqual([null, null]);
    const mine = (mailConnection: string) => store.add({ name: mailConnection, trigger: 'mail', action: 'notify', fields: ['date'], mailConnection, mailSender: 'a@example.test', mailSubject: 'parcel', mailPatterns: { date: 'date:' } }).rule.id;
    const [one, other] = [mine('gmail:1'), mine('gmail:x')];
    expect(store.addMailbox('gmail:2', 'me@example.test')).toBe('gmail:1');
    expect([store.rule(one), store.rule(other)].map((rule) => [rule!.mailConnection, rule!.mailPatterns])).toEqual([['gmail:2', { date: 'date:' }], ['gmail:x', { date: 'date:' }]]);
    expect(store.mailboxes()).toContainEqual({ id: 'gmail:2', name: 'me@example.test' }); expect(store.mailboxes()).toHaveLength(2);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
