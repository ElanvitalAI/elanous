// RAIL-WAITS-FOR-GREEN-CANARY: on 12-23 a person had to switch the rail off and on so that the next build did not install before the
// mandatory canary of the installed one was green. Real trigger tick, rail graph, install door, decision ledger and canary ledger.
import { expect, test } from 'bun:test';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

/** One build is installed and its mandatory canary said `reason` (null = it still runs). */
function installed(reason: string | null, expired = false, path?: string) {
  const s = scene(), sha = s.main(), db = canaryLedger(s.dir);
  try {
    db.query("INSERT INTO installs VALUES (?, '2026-12-19T00:00:00Z', ?, 'rail-1', ?)").run(sha, reason === 'ok' || expired ? 'fleet-canary-open' : 'fleet-canary-pending', reason ? 1 : Date.now() + 3_600_000);
    if (reason) db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'implement-1', JSON.stringify({ reason }));
    if (expired) db.query("INSERT INTO decisions VALUES (?, 'fleet-watch', 'Canary hold expired', '')").run(sha);
  } finally { db.close(); }
  s.land(0, path);
  return s;
}

test('green: the next safe build installs by itself', async () => {
  const s = installed('ok');
  await s.tick(60);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  expect(s.decisions()).toEqual(['auto']);
}, 60_000);

for (const [name, reason, expired] of [['red', 'verify/focused-red', false], ['not measured, its hold ran out', 'wall-timeout', true]] as const) {
  test(`${name}: nothing installs by itself, and an approved card does`, async () => {
    const s = installed(reason, expired);
    await s.tick(60);
    expect(s.calls).toEqual([]);
    const [card] = s.ledger.list({ status: 'open' });
    expect(JSON.stringify(card)).toContain('canary-not-green');
    s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'the next build repairs the canary');
    await s.tick(62);
    expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
    expect(s.decisions()).toEqual(['council-approve']);
  }, 60_000);
}

test('silence never installs over a canary that is not green, and a late answer still does', async () => {
  const s = installed('verify/focused-red');
  await s.tick(60);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card!.title).toStartWith('No green canary');
  const due = Math.ceil((Date.parse(card!.dueAt!) - Date.UTC(2026, 11, 19)) / 60_000);
  for (const m of [due + 1, due + 30]) await s.tick(m);
  expect(s.calls).toEqual([]);
  expect(s.decisions()).toEqual([]);
  expect(s.ledger.show(card!.id).status).toBe('open');
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'the next build repairs the canary');
  await s.tick(due + 32);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  expect(s.decisions()).toEqual(['council-approve']);
}, 60_000);

test('a canary that ends green after the batch was due: nothing was spent meanwhile, and the next tick installs', async () => {
  const s = installed(null), sha = s.main();
  for (const m of [60, 62]) await s.tick(m);
  expect(s.calls).toEqual([]);
  expect(s.decisions()).toEqual([]);
  const db = canaryLedger(s.dir);
  try { db.query("INSERT INTO results VALUES (?, 'implement-1', '{\"reason\":\"ok\"}')").run(s.info.commit); } finally { db.close(); }
  await s.tick(64);
  expect(s.calls.map(c => c.sha)).toEqual([sha]);
}, 60_000);

// 12-23 13:38: the card came out only after a canary of 20 minutes, and the install then waited for the answer as well.
test('CANARY-GIVES-WAY: a security range is asked about while the canary runs, once, and installs only after an answer', async () => {
  const s = installed(null, false, 'src/auth/access.ts');
  for (const m of [60, 62]) await s.tick(m);
  const cards = s.ledger.list({ status: 'all' });
  expect(cards.map(c => [c.status, c.title.startsWith('Canary still running')])).toEqual([['open', true]]);
  expect(s.calls).toEqual([]);
  const db = canaryLedger(s.dir);
  try { db.query("INSERT INTO results VALUES (?, 'implement-1', '{\"reason\":\"ok\"}')").run(s.info.commit); } finally { db.close(); }
  await s.tick(64);
  expect(s.calls).toEqual([]); // a green canary is no answer
  s.ledger.decide(cards[0]!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
  await s.tick(66);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  expect(s.ledger.list({ status: 'all' })).toHaveLength(1);
}, 60_000);

test('a hold that somebody opened over a red canary is not green', async () => {
  const s = installed('verify/focused-red'), db = canaryLedger(s.dir);
  try {
    db.query("UPDATE installs SET fact='fleet-canary-open'").run();
    db.query("INSERT INTO decisions VALUES (?, 'fleet-trial', 'real work stood in', '')").run(s.info.commit);
  } finally { db.close(); }
  await s.tick(60);
  expect(s.calls).toEqual([]);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(1);
}, 60_000);

test('still running: the install door itself refuses the clock rail, and says why', async () => {
  const s = installed(null);
  await s.tick(119, { regular: true });
  expect(s.calls).toEqual([]);
  expect(s.results).toEqual([78]);
  expect(JSON.stringify(s.steps())).toContain('the mandatory canary of the installed build is running');
}, 60_000);

// Both rules at once: a security range waits for an answer even over a green canary, and a canary that is not green has no default for anything.
for (const reason of ['ok', 'verify/focused-red']) {
  test(`a security range over a canary that said ${reason}: silence installs nothing, an answer that names the file does`, async () => {
    const s = installed(reason, false, 'src/auth/access.ts');
    await s.tick(60);
    const [card] = s.ledger.list({ status: 'open' });
    const due = Math.ceil((Date.parse(card!.dueAt!) - Date.UTC(2026, 11, 19)) / 60_000);
    for (const m of [due + 1, due + 30]) await s.tick(m);
    expect(s.calls).toEqual([]);
    expect(s.decisions()).toEqual([]);
    expect(s.ledger.show(card!.id).status).toBe('open');
    s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts, the next build is needed');
    await s.tick(due + 32);
    expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
    expect(s.decisions()).toEqual(['council-approve']);
  }, 60_000);
}

test('an approval that is not counted has no default either while the canary is not green', async () => {
  const s = installed('verify/focused-red', false, 'src/kit/stage-ledger/rail.ts');
  await s.tick(60);
  const [card] = s.ledger.list({ status: 'open' });
  const due = Math.ceil((Date.parse(card!.dueAt!) - Date.UTC(2026, 11, 19)) / 60_000);
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'HAND-7', delegation: 'simulation' }, 'looks fine'); // not a council seat
  for (const m of [61, due + 1, due + 30]) await s.tick(m);
  expect(s.calls).toEqual([]);
  expect(s.decisions()).toEqual([]);
}, 60_000);

// RAIL-NEVER-LEFT-WAITING: nobody answers. Within an hour of the card the next build installs, or its cause and the next step are written.
const mail = (dir: string) => {
  const store = openMsgStore(defaultMsgStorePath(dir));
  try { return store.listByRecipient('OP').map(m => m.body).join('\n'); } finally { store.close(); }
};
for (const [reason, path] of [['verify/wall-timeout', undefined], ['verify/focused-red', undefined], ['implement/agent-exit', undefined], ['verify/wall-timeout', 'src/auth/access.ts']] as const) {
  test(`${reason}${path ? ' under a security range' : ''}: a card that nobody answers is never left waiting`, async () => {
    const s = installed(reason, false, path);
    await s.tick(60);
    const [card] = s.ledger.list({ status: 'open' });
    const due = Math.ceil((Date.parse(card!.dueAt!) - Date.UTC(2026, 11, 19)) / 60_000);
    for (const m of [due + 1, due + 29]) await s.tick(m);
    expect(s.calls).toEqual([]);
    for (const m of [due + 31, due + 33]) await s.tick(m);
    expect(due + 31 - 60).toBeLessThanOrEqual(60);
    if (reason === 'verify/wall-timeout' && !path) { // the servers' reasons, not the build's
      expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
      expect(s.decisions()).toEqual(['release-decided']);
      expect(s.ledger.show(card!.id)).toMatchObject({ status: 'decided', choice: 'a', decidedBy: { agent: 'RELEASE-ROCKET' } });
      expect(s.ledger.show(card!.id).note).toContain('did not measure the build (verify/wall-timeout)');
    } else { // a defect of the build, or a file somebody must read
      expect(s.calls).toEqual([]);
      expect(s.decisions()).toEqual([]);
      expect(s.ledger.show(card!.id).status).toBe('open');
    }
    if (reason === 'verify/focused-red') expect(mail(s.dir)).toContain('found a defect (verify/focused-red). Next: land its repair');
    if (reason === 'implement/agent-exit') expect(mail(s.dir)).toContain("not known to be the servers' (implement/agent-exit). Next: find out why");
    if (path) expect(mail(s.dir)).not.toContain('RELEASE-ROCKET decides');
  }, 60_000);
}

for (const taken of [false, true]) test(`an answer that did not count, then the servers' reasons: the release seat decides on a card of its own${taken ? ', unless somebody else closed it' : ''}`, async () => {
  const s = installed('verify/wall-timeout');
  await s.tick(60);
  const [card] = s.ledger.list({ status: 'open' });
  const due = Math.ceil((Date.parse(card!.dueAt!) - Date.UTC(2026, 11, 19)) / 60_000);
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'HAND-7', delegation: 'simulation' }, 'looks fine'); // not a council seat
  for (const m of [61, due + 1, due + 29]) await s.tick(m);
  expect(s.calls).toEqual([]);
  const ref = card!.refs!.find(r => r.startsWith('rail-install:'))! + ':release';
  if (taken) {
    const mine = s.ledger.raiseOnce({ title: 'Release decides', category: 'scope', raisedBy: { agent: 'HAND-7' }, refs: [ref], scqa: card!.scqa, options: card!.options, recommendation: card!.recommendation }, ref);
    s.ledger.decide(mine.id, 'a', { kind: 'auto', agent: 'HAND-7', delegation: 'simulation' }, 'go');
  }
  await s.tick(due + 31);
  if (taken) {
    expect(s.calls).toEqual([]);
    expect(s.decisions()).toEqual([]);
    return;
  }
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  expect(s.decisions()).toEqual(['release-decided']);
  const own = s.ledger.list({ status: 'all' }).find(e => e.id !== card!.id)!;
  expect(own).toMatchObject({ status: 'decided', choice: 'a', decidedBy: { agent: 'RELEASE-ROCKET' } });
  expect(own.note).toContain('did not measure the build');
}, 60_000);
