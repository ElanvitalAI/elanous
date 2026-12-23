import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';

const file = 'src/auth/access.ts';

test('legacy timeout is not a security approval on the regular rail', async () => {
  const s = scene();
  const base = s.info.commit;
  s.land(0, file);
  const head = s.main(), pair = `${base}..${head}`;
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  appendFileSync(join(s.dir, 'loops/rail-on-landing.jsonl'), JSON.stringify({ pair, batch: pair, decision: 'council-timeout-default' }) + '\n');
  await s.tick(119, { regular: true });
  expect(s.results).toEqual([78]);
  expect(s.calls).toEqual([]);
}, 60000);

test('landing trigger ignores an old security timeout on the prior path', async () => {
  const s = scene();
  const base = s.info.commit;
  s.land(0, file);
  const pair = `${base}..${s.main()}`;
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  appendFileSync(join(s.dir, 'loops/rail-on-landing.jsonl'), JSON.stringify({ pair, batch: pair, decision: 'council-timeout-default' }) + '\n');
  await s.tick(60);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(1);
  expect(s.events()).toEqual([]);
  expect(s.calls).toEqual([]);
  await s.tick(75);
  expect(s.events()).toEqual([]);
  expect(s.calls).toEqual([]);
}, 60000);

test('green safe prefix proceeds once the security question is past its deadline', async () => {
  const s = scene();
  s.land(0);
  const safe = s.main();
  s.land(1, file);
  await s.tick(61);
  expect(s.calls).toEqual([]);
  await s.tick(77);
  expect(s.calls.map(c => c.sha)).toEqual([safe]);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(1);
}, 60000);

test('an unknown main check cannot release the safe prefix', async () => {
  const s = scene();
  s.land(0);
  s.land(1, file);
  mainCheck(s.dir, 'unknown', s.main());
  await s.tick(61);
  expect(s.calls).toEqual([]);
}, 60000);

test('a security change reversed by a new commit receives a new notice', async () => {
  const s = scene();
  s.land(0, file);
  await s.tick(60);
  const first = s.ledger.list({ status: 'open' })[0];
  expect(first).toBeDefined();
  s.revert();
  await s.tick(62);
  const open = s.ledger.list({ status: 'open' });
  expect(open).toHaveLength(1);
  expect(open[0]!.id).not.toBe(first!.id);
  expect(s.ledger.show(first!.id).status).toBe('withdrawn');
  await s.tick(77);
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try {
    const reminders = store.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes('Security install question reminder'));
    expect(reminders.map(m => m.body).some(body => body.includes(open[0]!.id))).toBe(true);
    expect(reminders.map(m => m.body).some(body => body.includes(first!.id))).toBe(false);
    expect(reminders.filter(m => m.body.includes(open[0]!.id))).toHaveLength(1);
  } finally { store.close(); }
  await s.tick(92);
  const secondStore = openMsgStore(defaultMsgStorePath(s.dir));
  try {
    const reminders = secondStore.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes('Security install question reminder') && m.body.includes(open[0]!.id));
    expect(reminders).toHaveLength(2);
    expect(reminders.some(m => m.body.includes('reminder 1:'))).toBe(true);
    expect(reminders.some(m => m.body.includes('reminder 2:'))).toBe(true);
  } finally { secondStore.close(); }
  expect(s.events()).toEqual([]);
  expect(s.calls).toEqual([]);
}, 60000);
