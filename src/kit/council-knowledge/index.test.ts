// Replay of 49 council meetings (2026-12-20T22:08Z to 12-22T22:07Z) with each part of the bundle on and off. The last ten are the first scored ones.
import { expect, test } from 'bun:test';
import { buildBundle, causeRow, decide, line, outcomeRows, PARTS, plain, reasons, waitingFor, type LeverRow, type Part, type Reading, type Row } from './index.js';
import saved from './fixtures/meetings49.json';

const answers: LeverRow[] = saved.answers.map(a => ({ lever: String(a[0]), at: String(a[1]), result: String(a[2]), why: saved.why[Number(a[3])]! }));
const readings: Reading[] = Object.entries(saved.readings).flatMap(([key, values]) => {
  const [stage, name, cause] = key.split('|');
  return values.map((value, i) => ({ at: saved.meetings[i]!.read, stage: stage!, name: name!, value, cause: cause === '1' }));
});
const meetings = saved.meetings.map(m => ({ at: m.at, stages: m.stages.map(s => ({ id: String(s[0]), owner: String(s[1]), lever: String(s[2]), shown: Number(s[3] ?? 0), after: String(s[4]), wired: s[5] === true })) }));
const RULE = { hours: 24, failures: 3, moved: 2 };

/** What became of the orders each arm still gives (first line) and holds back (second), by the order's own ledger until the next meeting. */
function replay(from: number, to: number, parts: readonly Part[]) {
  const given = { ran: 0, failed: 0, 'no answer': 0 }, held = { ...given };
  for (const m of meetings.slice(from, to)) {
    const rows: Row[] = [...outcomeRows(m.stages, answers, m.at, RULE, readings),
      ...m.stages.map(s => ({ part: 'levers' as const, stage: s.id, at: '2026-12-20T14:00:00Z', source: 'rx-levers.yaml', text: s.lever, blocks: !s.wired }))];
    const b = buildBundle(rows, { at: m.at, stages: m.stages.map(s => s.id), parts, maxChars: 6000 }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
    for (const d of decide(m.stages, b)) (d.choice === 'act' ? given : held)[m.stages.find(s => s.id === d.stage)!.after as keyof typeof given]++;
  }
  return [Object.values(given).join(' '), Object.values(held).join(' ')];
}

test('the 39 earlier meetings: past answers hold 19 orders that failed and none that ran', () => {
  expect(replay(0, 39, [])).toEqual(['29 62 98', '0 0 0']);
  expect(replay(0, 39, ['outcomes'])).toEqual(['29 43 89', '0 19 9']);
  expect(replay(0, 39, ['levers', 'outcomes'])).toEqual(['29 43 51', '0 19 47']);
});
test('the first ten scored meetings: the three orders that ran and were held before are given again', () => {
  expect(replay(39, 49, [])).toEqual(['5 39 20', '0 0 0']);
  expect(replay(39, 49, ['outcomes'])).toEqual(['5 23 19', '0 16 1']);
});

const row = (part: Part, stage: string, at: string, text = 'x'): Row => ({ part, stage, at, source: 's', text });
const AT = '2026-12-22T13:00:00Z';
test('a row from the decision time or later, or without a readable time, never enters', () => {
  const b = buildBundle([row('docs', 'a', '2026-12-22T12:59:59Z'), row('docs', 'a', AT), row('docs', 'a', '2026-12-22T14:00:00Z'), row('docs', 'a', 'soon')], { at: AT, stages: ['a'], parts: PARTS, maxChars: 1000 }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
  expect(b.items.map(r => r.at)).toEqual(['2026-12-22T12:59:59Z']);
  expect(b.dropped).toEqual({ later: 3, unsourced: 0, size: 0 }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
});
test('a row without a source is left out and counted', () => {
  const at = '2026-12-22T12:00:00Z', b = buildBundle([row('docs', 'a', at), { ...row('docs', 'a', at), source: '' }, { ...row('docs', 'a', at), source: '  ' }], { at: AT, stages: ['a'], parts: PARTS, maxChars: 1000 }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
  expect(b.items.length).toBe(1);
  expect(b.dropped).toEqual({ later: 0, unsourced: 2, size: 0 }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
});
test('over the cap whole rows are left out and counted, and every stage gets its newest row first', () => {
  const all = [row('causes', 'a', '2026-12-22T12:03:00Z'), row('causes', 'a', '2026-12-22T12:02:00Z'), row('causes', 'b', '2026-12-22T12:01:00Z'), row('docs', 'a', '2026-12-22T12:04:00Z')];
  const maxChars = 2 * (line(all[0]!).length + 1), b = buildBundle(all, { at: AT, stages: ['a', 'b'], parts: PARTS, maxChars }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
  expect(b.items.map(r => `${r.stage} ${r.at.slice(11, 16)}`)).toEqual(['a 12:03', 'b 12:01']);
  expect(b.chars).toBeLessThanOrEqual(maxChars);
  expect(b.dropped).toEqual({ later: 0, unsourced: 0, size: 2 });
});
const s1 = [{ id: 'a', owner: 'O', lever: 'l', shown: 1 }];
const ans = (hour: string, result = 'failed', why = 'none in 3 h'): LeverRow => ({ lever: 'l', at: `2026-12-22T${hour}:00:00Z`, result, why });
const read = (hour: string, value: number | null, cause = true): Reading => ({ at: `2026-12-22T${hour}:30:00Z`, stage: 'a', name: cause ? 'jobs' : 'queue', value, cause });
const failed = [ans('09'), ans('10', 'failed', 'none in 4 h'), ans('11')], same = [read('10', 5), read('12', 5)];
const blocks = (a: LeverRow[], r: Reading[]) => outcomeRows(s1, a, AT, RULE, r)[0]!.blocks;
test('three failures for one reason that still stands hold the order', () => { expect(blocks(failed, same)).toBe(true); });
test('a success, another reason, a moved cause or a moved queue frees it', () => {
  expect(blocks([...failed, ans('12', 'pulled')], same)).toBe(false);
  expect(blocks([ans('09', 'failed', 'locked'), ...failed.slice(1)], same)).toBe(false);
  expect(blocks(failed, [read('10', 5), read('12', 11)])).toBe(false);
  expect(blocks(failed, [...same, read('10', 40, false), read('12', 10, false)])).toBe(false);
});
test('a reason nobody measured, before or after the failure, does not hold the order', () => {
  expect(blocks(failed, [])).toBe(false);
  expect(blocks(failed, [read('10', 5)])).toBe(false);
  expect(blocks(failed, [read('10', null), read('12', 5)])).toBe(false);
  expect(outcomeRows(s1, failed, AT, RULE, [])[0]!.text).toContain('Nothing records whether that reason still stands.');
});
test('a reading taken at the decision time or later is not used, and the row carries the time of the newest reading it used', () => {
  const now = { ...read('12', 50), at: AT };
  expect(blocks(failed, [...same, now, read('14', 50)])).toBe(true);
  expect(blocks(failed, [read('10', 5), now])).toBe(false); // nothing was read between the failure and the decision
  expect(outcomeRows(s1, failed, AT, RULE, [...same, now])[0]!.at).toBe('2026-12-22T12:30:00Z');
});
test('a reading at the decision time does not hold the order in the final decision either', () => {
  const run = (r: Reading[]) => { const b = buildBundle(outcomeRows(s1, failed, AT, RULE, r), { at: AT, stages: ['a'], parts: PARTS, maxChars: 1000 }); return { row: b.items[0]!, dropped: b.dropped, choice: decide(s1, b)[0]!.choice }; }; // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — replay or synthetic bundle test.
  const late = run([read('10', 5), { ...read('12', 5), at: AT }]);
  expect(late.choice).toBe('act');
  expect(late.dropped).toEqual({ later: 0, unsourced: 0, size: 0 });
  expect(late.row.at).toBe('2026-12-22T11:00:00Z'); // the last answer, not the late reading
  expect(late.row.text).toContain('Nothing records whether that reason still stands.');
  const early = run(same);
  expect([early.choice, early.row.at]).toEqual(['none', '2026-12-22T12:30:00Z']);
});
test('two readings with different names are not a before and an after', () => {
  expect(blocks(failed, [read('10', 5), { ...read('12', 5), name: 'other jobs' }])).toBe(false);
});
test('a cause row is counted from the ledger, largest first, and an empty ledger writes none', () => {
  const e = (at: string, why: string) => ({ at: `2026-12-22T${at}:00Z`, why });
  const c = reasons([e('12:10', 'job 12 queued'), e('12:20', 'job 13 queued'), e('12:30', 'host down'), e('11:00', 'old'), e('13:10', 'later')], AT, 1);
  expect(c).toEqual({ 'job # queued': 2, 'host down': 1 });
  expect(causeRow('a', 's', AT, 'Checks', c, 1)[0]!.text).toBe('Checks: 3. 2 «job # queued».');
  expect(causeRow('a', 's', AT, 'Checks', {}, 1)).toEqual([]);
  expect(plain('spot-aws-12-3 at 2026-12-22T10:00:00.000Z rc=1')).toBe('spot-aws-# at # rc=#');
});
test('a stage without a number is unknown, not acted on', () => {
  expect(decide([{ id: 'a', owner: 'O', lever: 'l', shown: null }], buildBundle([], { at: AT, stages: ['a'], parts: PARTS, maxChars: 10 }))[0]!.choice).toBe('unknown');
});
test('a PR that left the park no longer waits, and later events are not read', () => {
  const e = (at: string, event: string, pr: number, why = '') => ({ at: `2026-12-22T${at}:00Z`, event, pr, why });
  expect(waitingFor([e('12:00', 'train.parked', 1, 'check'), e('12:10', 'train.parked', 2, 'check'), e('12:20', 'train.landed', 2), e('12:30', 'train.parked', 3, 'review'), e('13:30', 'train.unpark', 1), e('05:00', 'train.parked', 4, 'check')], AT, 6, w => w))
    .toEqual({ check: 1, review: 1 });
});
