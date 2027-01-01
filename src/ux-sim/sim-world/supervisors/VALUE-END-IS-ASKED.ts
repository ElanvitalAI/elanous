// 12-30 15:00 and 15:34 the two values that let rented servers use the relay ended. Both had been asked about, one letter for each key among 59 others in two days, and
// the mail door had given them to the chief of staff as routine. Placements fell from 182 an hour to 1. The real write door, ledger, shipped registry, hourly audit, mail
// store, door rule, Guardian's check and failure inbox. Stand-ins: the clock and the relay's record.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { postIncidentMail } from '../../../kit/incident/live.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { cosDoorVerdict, readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { setOpsValue, showRows, unsetOpsValue } from '../../../kit/ops-values/door.js';
import { nameEndedValues } from '../../../kit/ops-values/ended-refusals.js';
import { parseOpsRegistry } from '../../../kit/ops-values/index.js';
import { parseUntil } from '../../../kit/op-phase/index.js';
import { opsLedgerPath } from '../../../kit/ops-values/store.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { opsRegistryPath, opsValuesSig, resetOpsValuesMemo, withOpsValues } from '../../../kit/ops-values/reader.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, END = Date.parse('2099-01-01T06:00:00Z'); // not-policy: unit conversion and the made-up clock
const LIST = 'llm/mix.yaml#hq_relay.spot_key.backends', SWITCH = 'llm/mix.yaml#hq_relay.spot_key.enabled', PLACES = 'stage-slots.yaml#stages.cheap-check.ceiling', SEATS = 'llm/mix.yaml#hq_relay.backends.codex.max_sessions';

async function world(root: string, run: (w: ReturnType<typeof open>) => Promise<void>) {
  const prev = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo();
  const w = open(root);
  try { await run(w); return { ok: true as const }; }
  catch (e) { return { ok: false as const, reason: 'a value ended without an answer', diff: e instanceof Error ? e.message : String(e) }; }
  finally { w.store.close(); if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; resetOpsValuesMemo(); }
}
function open(root: string) {
  mkdirSync(join(root, 'land-graph'), { recursive: true }); writeFileSync(join(root, 'land-graph', 'train.jsonl'), '');
  const store = openMsgStore(join(root, 'mail.db'));
  const box = (to: string) => store.listByRecipient(to, 0, 200).filter(m => m.body.startsWith('[OPS-VALUES]'));
  return { root, store, box,
    put: async (key: string, value: string, by: string, untilMs: number, more: { ends?: boolean; at?: number } = {}) => {
      const r = await setOpsValue({ key, value, by, why: 'measured', untilMs, ...(more.ends ? { ends: true } : {}) }, { stateRoot: root, now: new Date(more.at ?? END - 72 * HOUR) });
      assert.ok(r.ok, r.error); },
    hour: (at: number) => { const row = runAudit({ stateRoot: root, nowMs: at, run: () => ({ rc: 0, out: 'ok' }), incidents: null, expiryMail: (key, to, body, deadlineAt, info, urgent) =>
      postIncidentMail(store, { from: 'LANDING-AUDIT', key, to, body, ...(info ? {} : { meta: { actionRequired: true, deadlineAt, ...(urgent ? { priority: 1 } : {}) } }) }).id > 0 });
      if ('ops_expiry' in row && row.ops_expiry && 'error' in row.ops_expiry) throw new Error(row.ops_expiry.error); },
    relay: (at: number) => (withOpsValues('llm/mix.yaml', { hq_relay: { backends: { codex: { max_sessions: 3 } }, spot_key: { enabled: false, backends: ['agy'] } } }, { stateRoot: root, now: new Date(at) }) as
      { hq_relay: { backends: { codex: { max_sessions: number } }; spot_key: { enabled: boolean; backends: string[] | string } } }).hq_relay,
  };
}
const list = (v: string[] | string) => String(v);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'VALUE-END-IS-ASKED-ONCE', title: 'One letter for a seat names every value that ends, a day before and again two hours before', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'asked'), async w => {
    await w.put(LIST, 'agy,codex,paid-luna', 'DIRECTOR', END); await w.put(SWITCH, 'true', 'OP', END + HOUR / 2); await w.put(PLACES, '28', 'OP', END + 5 * HOUR);
    await w.put('stage-slots.yaml#stages.fleet-impl.ceiling', '80', 'OP', END + 70 * HOUR);
    w.hour(END - 25 * HOUR); assert.equal(w.box('OP').length, 0, 'nothing is due yet');
    for (let h = 24; h >= 4; h--) w.hour(END - h * HOUR + HOUR / 4);
    const early = w.box('OP'); assert.equal(early.length, 1, `one letter a day before, not ${early.length}`);
    for (const part of [LIST, SWITCH, PLACES, '= agy,codex,paid-luna · ends 2099-01-01T06:00:00.000Z · then it stays at agy,codex until you answer', `${SWITCH} = true`, `${PLACES} = 28 · ends 2099-01-01T11:00:00.000Z · it goes to 8 by itself`, 'read by: the relay: which brains a rented server may use'])
      assert.ok(early[0]!.body.includes(part), `the letter does not say: ${part}\n${early[0]!.body}`);
    assert.ok(!early[0]!.body.includes('fleet-impl.ceiling'), 'what ends three days later is not asked now');
    assert.equal(early[0]!.needsAck, true);
    // The seat's own box: the same letter without its class goes to the chief of staff, as on 12-29.
    const door = readCosDoorPolicy()!, post = { from: 'LANDING-AUDIT', to: 'OP', kind: 'request', body: early[0]!.body };
    assert.equal(cosDoorVerdict(door, { ...post, refs: early[0]!.refs }, null, 0).action, 'pass'); assert.notEqual(cosDoorVerdict(door, { ...post, refs: ['incident:ops-expiry:x'] }, null, 0).action, 'pass');
    w.hour(END - 2 * HOUR - HOUR / 4); const both = w.box('OP'); assert.equal(both.length, 2, 'the second letter, at the last look before the last two hours');
    const last = both.find(m => m.id !== early[0]!.id)!; assert.ok(last.body.includes(LIST) && last.body.includes(SWITCH) && !last.body.includes(PLACES)); assert.equal(last.priority, 1);
    // The number of rented servers means money: it is asked about twice, ends at its time, and says so once.
    const spots = 'guardian-spot-workers/fleet.yaml#fleet.max_workers', late = END + 200 * HOUR; await w.put(spots, '30', 'OP', late);
    for (const h of [-23, -2.5, 0.4, 1.4, 5]) w.hour(late + h * HOUR);
    const money = w.box('OP').filter(m => m.body.includes(spots)); assert.equal(money.length, 3, `asked twice and one line at the end, not ${money.length}`);
    assert.ok(money.some(m => /it went to \d+ by itself/u.test(m.body))); assert.notEqual(showRows({ stateRoot: w.root, now: new Date(late + 1) }).rows.find(r => r.key === spots)!.effective, 30);
    recorder.event('ops-value.end-asked', { letters: both.length, values: 3 });
  }) },
  { id: 'VALUE-KEPT-UNTIL-ANSWERED', title: 'A marked value stays past its end until a seat answers, and its paid members end at their time', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'kept'), async w => {
    await w.put(LIST, 'agy,codex,paid-luna', 'DIRECTOR', END); await w.put(SWITCH, 'true', 'OP', END); await w.put(SEATS, '58', 'GUARDIAN', END); await w.put('llm/mix.yaml#hq_relay.backends.paid-luna.enabled', 'true', 'OP', END); await w.put(PLACES, '28', 'OP', END);
    const before = opsValuesSig(w.root, END - 1), soon = w.relay(END - 1), after = w.relay(END + 1);
    assert.deepEqual([soon.spot_key.enabled, list(soon.spot_key.backends)], [true, 'agy,codex,paid-luna']);
    assert.deepEqual([after.spot_key.enabled, list(after.spot_key.backends)], [true, 'agy,codex'], 'the road stays open, its paid part ends');
    assert.equal(after.backends.codex.max_sessions, 3, 'a value of a loop, which answers no letter, ends at its time');
    assert.notEqual(opsValuesSig(w.root, END + 1), before, 'readers that keep a copy look again at the end');
    const show = (key: string, at: number) => showRows({ stateRoot: w.root, now: new Date(at) }).rows.find(r => r.key === key)!;
    assert.deepEqual([show('llm/mix.yaml#hq_relay.backends.paid-luna.enabled', END + 1).effective, show(PLACES, END + 1).effective], [false, 8], 'a paid switch and an unmarked value end');
    const count = () => w.box('OP').filter(m => m.body.includes(SWITCH)).length;
    w.hour(END - 20 * HOUR); w.hour(END + HOUR / 4); const first = count(); w.hour(END + HOUR); assert.equal(count(), first, 'not every hour');
    for (const h of [2.2, 6.2, 24.2, 48.2]) w.hour(END + h * HOUR);
    assert.equal(count(), first + 4, 'the letter comes again after two hours, six hours and every day'); assert.ok(w.box('OP').some(m => m.priority === 1 && m.body.includes('without an answer') && m.body.includes('it stays at agy,codex until you answer')));
    // Each command of each letter, as it stands there, is one the door takes: before the end, and past it.
    let n = 0; const words = (line: string) => [...line.matchAll(/'([^']*)'|(\S+)/gu)].map(m => m[1] ?? m[2]!), letters = w.box('OP').filter(m => m.body.includes('Keep: ')); assert.ok(letters.length > 3);
    for (const letter of letters) for (const line of letter.body.split('\n').filter(l => /^(?:Keep|Let go): eln /u.test(l))) {
      const now = new Date(letter.body.includes('without an answer') ? END + 3 * HOUR : END - 20 * HOUR), [, , verb, key, ...rest] = words(line.replace(/^[^:]+: /u, '').replace(' (or any later time).', '')), flag = (f: string) => rest[rest.indexOf(f) + 1]!;
      const tried = join(universeRoot, `tried-${++n}`); cpSync(w.root, tried, { recursive: true });
      const out = verb === 'unset' ? await unsetOpsValue(key!, flag('--by'), flag('--why'), { stateRoot: tried, now }) : await setOpsValue({ key: key!, value: rest[0]!, by: flag('--by'), why: flag('--why'), untilMs: parseUntil(flag('--until'), now), ends: rest.includes('--ends') }, { stateRoot: tried, now });
      assert.ok(out.ok, `the door refuses «${line}»: ${out.error}`);
    }
    // «Keep» is a new end; «let go» is unset, or --ends when it is set. Both stop the letters.
    await w.put(LIST, 'agy,codex', 'OP', END + 400 * HOUR, { at: END + 49 * HOUR }); await unsetOpsValue(SWITCH, 'OP', 'let go', { stateRoot: w.root, now: new Date(END + 49 * HOUR) });
    assert.deepEqual([w.relay(END + 50 * HOUR).spot_key.enabled, list(w.relay(END + 50 * HOUR).spot_key.backends)], [false, 'agy,codex']);
    const answered = w.box('OP').length; w.hour(END + 73 * HOUR); assert.equal(w.box('OP').length, answered, 'an answered value is not asked about again');
    await w.put(SWITCH, 'true', 'OP', END + 80 * HOUR, { ends: true, at: END + 74 * HOUR }); w.hour(END + 79 * HOUR);
    assert.deepEqual([w.relay(END + 79 * HOUR).spot_key.enabled, w.relay(END + 80 * HOUR + 1).spot_key.enabled, w.box('OP').length], [true, false, answered], 'a value that may end does end, unasked');
    const reg = (rule: object) => () => parseOpsRegistry({ version: 1, writers: ['OP'], answering_seats: ['OP'], keys: { 'a.yaml#b': { owner: 'OP', keep_until_answered: true, ...rule } } });
    assert.doesNotThrow(reg({ type: 'int' }));
    for (const rule of [{ type: 'money', currency: 'USD', min: 0, max: 5 }, { type: 'paid-int', min: 0, max: 5 }, { type: 'int', owner: 'CROWN' }, { type: 'string', allowed: ['agy', 'paid-luna'] }]) assert.throws(reg(rule), /keep_until_answered|ends_anyway/u, JSON.stringify(rule));
    // Each new mark is a decision: nothing that can raise spending or loosen a check may stand here.
    assert.deepEqual(readOpsRegistry(opsRegistryPath()).keys.filter(k => k.keepUntilAnswered).map(k => k.pattern).sort(), ['fleet-conductor.yaml#yield.relay_missions_max', 'fleet-conductor.yaml#yield.subagent_brain_max', 'fleet-conductor.yaml#yield.subagent_code_max',
      'green-command.yaml#readers', 'llm/mix.yaml#hq_relay.backends.agy.max_sessions', SEATS, LIST, SWITCH, 'stage-slots.yaml#stages.fleet-impl.ceiling']);
    recorder.event('ops-value.kept', { letters: answered });
  }) },
  { id: 'OLD-AND-OFF-VALUES-END', title: 'A value written before the rule, or one that switches something off, ends at its time', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'off'), async w => {
    const READERS = 'green-command.yaml#readers', at = (key: string, ms: number) => showRows({ stateRoot: w.root, now: new Date(ms) }).rows.find(r => r.key === key)!, usual = 4;
    const reads = (ms: number) => (withOpsValues('green-command.yaml', { readers: usual }, { stateRoot: w.root, now: new Date(ms) }) as { readers: number }).readers;
    // An old ledger: its rows came from a program that did not know the rule. The column is empty, or holds what a newer write of the key had left there.
    const old = (left: number | null) => { const db = new Database(opsLedgerPath(w.root)); db.query('UPDATE ops_values SET ends = ?').run(left); db.close(); resetOpsValuesMemo(); };
    for (const [value, left] of [['0', null], ['0', 999], ['7', null], ['7', 999]] as const) {
      await w.put(READERS, value, 'OP', END); old(left);
      assert.deepEqual([reads(END - 1), reads(END + 1), at(READERS, END + 1).source], [Number(value), usual, 'expired'], `an old ${value} ends as it promised, and reading starts again`);
    }
    // New rows: a stop ends too; only what lets work go on waits for an answer.
    await w.put(READERS, '0', 'OP', END); assert.deepEqual([reads(END - 1), reads(END + 1)], [0, usual], 'a new stop does not outlive its end');
    await w.put(SEATS, '0', 'OP', END); w.hour(END - 20 * HOUR); assert.ok(w.box('OP').some(m => m.body.includes(`${SEATS} = 0 · ends`) && m.body.includes(`it goes to ${at(SEATS, END).yamlDefault} by itself`)), 'and its letter says so');
    await w.put(READERS, '7', 'OP', END); assert.deepEqual([reads(END - 1), reads(END + 1)], [7, 7]);
    await w.put(SWITCH, 'false', 'OP', END); assert.equal(at(SWITCH, END + 1).source, 'expired', 'a switch turned off is not kept off');
    recorder.event('ops-value.off-ends', { usual });
  }) },
  { id: 'ENDED-VALUE-NAMED-BESIDE-ITS-REFUSALS', title: 'A jump of one refusal right after a value ended names that value', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'named'), async w => {
    await w.put(LIST, 'agy,codex,paid-luna', 'OP', END, { ends: true });
    const book = join(w.root, 'brain-relay'); mkdirSync(book, { recursive: true });
    const row = (minute: number, code: string) => JSON.stringify({ event: 'brain-relay', at: new Date(END + minute * 60_000).toISOString(), outcome: code === 'ok' ? 'ok' : 'refused', code });
    const rows = [...Array.from({ length: 6 }, (_, i) => row(-16 + i, 'spot-scope')), ...Array.from({ length: 25 }, (_, i) => row(-16 + i / 3, 'saturated')), ...Array.from({ length: 25 }, (_, i) => row(i / 10, 'saturated'))];
    const write = (more: string[]) => writeFileSync(join(book, 'audit.jsonl'), [...rows, ...more, '{"torn'].join('\n'));
    const look = (minute: number) => nameEndedValues(w.root, new Date(END + minute * 60_000)), inbox = () => { try { return readFileSync(join(w.root, 'failure-inbox.jsonl'), 'utf8'); } catch { return ''; } };
    write([]); assert.deepEqual(look(3), [], 'a steady refusal is not a jump'); assert.equal(inbox(), '');
    write(Array.from({ length: 30 }, (_, i) => row(i / 10, 'spot-scope')));
    const [line] = look(3); assert.ok(line?.includes('«spot-scope»: 30 in 10 minutes, 6 in the 10 before') && line.includes(`${LIST} (agy,codex,paid-luna until 2099-01-01T06:00:00.000Z, now `), `the line: ${line}`);
    assert.ok(inbox().includes(LIST), 'the failure names the value'); const once = inbox(); look(6); assert.equal(inbox(), once, 'one failure, not one every three minutes');
    write(Array.from({ length: 30 }, (_, i) => row(60 + i / 10, 'spot-scope'))); assert.deepEqual(look(63), [], 'a jump an hour later is not laid at its door');
    recorder.event('ops-value.named', { line });
  }) },
];
