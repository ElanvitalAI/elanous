// LOOPS-TAB-SCROLL (CEO 12-01 17:4x): the two list tabs of the supervision space — «↻ loops (N)» (loop agents) and «⏱ triggers (M)»
// (triggers) — scroll, page and filter. Fake registry: 3 loop agents · 40 triggers (one in exception · 25 ported from cron).
// Expected strings are literals (independent of the product's render helpers).
import { describe, expect, test } from 'bun:test';
import { initialListState, listKey, listPageRows, positionLabel, splitKeys, visibleItems, type ListState } from './list-scroll.js';
import { loopAgentsListLines, triggersListLines, withLoopStates, type LoopAgentListEntry, type LoopListEntry, type LoopFacts } from './loop-agents.js';

const NOW = Date.parse('2026-12-01T08:43:00.000Z');
const strip = (line: string): string => line.replace(/\u001b\[[0-9;]*m/g, '');

// 40 triggers: t00…t14 graph triggers · cron-job-NN-<4 hex> × 25 ported from cron · t07 in exception.
const triggerEntries = (): LoopListEntry[] => Array.from({ length: 40 }, (_, k) => {
  const id = k < 15 ? `t${String(k).padStart(2, '0')}` : `cron-job-${String(k).padStart(2, '0')}-a1b2`;
  const exception = id === 't07';
  return {
    agent: { id, owner: 'OP', stage: 'live', lastStatus: exception ? 'exception' : 'done', lastAt: '2026-12-01T08:40:00.000Z', ...(k % 2 ? { cron: '*/10 * * * *', timeZone: 'UTC' } : {}) },
    fireAtMs: [],
    last: exception ? { error: 'graph run failed: ended at failed\nsecond line', card: 'msg#255723' } : { error: null, card: null },
    ...(k === 0 ? { supervisor: 'guardian' } : {}),
  };
});
const TOTALS = { loopAgents: 3, triggers: 40, fromCron: 25, exceptions: 1 };
const agents: LoopAgentListEntry[] = [
  { id: 'dsp', address: 'DSP', state: 'alive', level: 'live', lastTickAt: '2026-12-01T08:40:00.000Z', unread: 2, wake: { id: 'dsp-agent', status: 'done', error: null } },
  { id: 'brd', address: 'BRD', state: 'never', level: 'live', lastTickAt: null, unread: 0 },
  { id: 'memory-steward', address: 'MEMORY-STEWARD', state: 'alive', level: 'live', lastTickAt: '2026-12-01T08:13:00.000Z', unread: null, wake: { id: 'memory-steward-agent', status: 'exception', error: 'graph run failed: ended at failed' } },
];

// LEAD-DISPLAY-NAME · GRD-SPACE-ORG-RENAME: rows show the liaison-map display name (DSP → DISPATCH · BRD → SUPPLY · MEMORY-STEWARD → MEMORY)
describe('loop agents tab «↻ loops (N)» — loop agents only', () => {
  test('literal screen: header, totals line, position, exception (wake trigger) row first, cursor on it', () => {
    const shown = loopAgentsListLines('sup', agents, TOTALS, initialListState, NOW, 140, 24, false);
    expect(shown.lines).toEqual([
      '● ↻ loops (3) · SUP · 1 need a look',
      '  loop agents 3 · triggers 40 (25 from cron) · exceptions 1',
      '  1–3 / 3 · page 1/1 · read-only · ↑↓ PgUp/PgDn g/G wheel · n/p page · / search · e exceptions · a all · Enter open',
      '─'.repeat(140),
      '› ● MEMORY   memory-steward · alive · tick 30m · wake exception · ✕ graph run failed: ended at failed',
      '  ● DISPATCH dsp · alive · tick 3m · unread 2 · wake done',
      '  ● SUPPLY   brd · never · tick —',
    ]);
    expect(shown.ids).toEqual(['memory-steward', 'dsp', 'brd']);
  });
  test('colour: the exception row dot and the header are red; never-ticked is dim', () => {
    const lines = loopAgentsListLines('SUP', agents, TOTALS, initialListState, NOW, 140, 24, true).lines;
    expect(lines[0]!.startsWith('\u001b[31m● ↻ loops (3)')).toBe(true);
    expect(lines[4]).toContain('\u001b[31m●\u001b[0m MEMORY ');
    expect(lines[6]).toContain('\u001b[2m●\u001b[0m SUPPLY');
  });
  test('no trigger row is in the loop agents tab', () => {
    const text = loopAgentsListLines('SUP', agents, TOTALS, initialListState, NOW, 140, 24, false).lines.join('\n');
    expect(text).not.toContain('cron-job-');
    expect(text).not.toContain('t07');
  });
});

describe('triggers tab «⏱ triggers (M)» — triggers only, scrolls at height 24', () => {
  test('first screen: header, totals, «1–19 / 40 · page 1/3», the exception row first with its error first line and card', () => {
    const shown = triggersListLines('SUP', triggerEntries(), TOTALS, initialListState, NOW, 200, 24, false);
    expect(shown.lines.length).toBe(23);
    expect(shown.lines[0]).toBe('● ⏱ triggers (40) · SUP · 1 in exception');
    expect(shown.lines[1]).toBe('  loop agents 3 · triggers 40 (25 from cron) · exceptions 1');
    expect(shown.lines[2]!.startsWith('  1–19 / 40 · page 1/3 · read-only')).toBe(true);
    expect(shown.lines[4]).toBe('› ● t07              ▁▁▁▁▁▁  3m · exception · cron · next 08:50 · owner OP · ✕ graph run failed: ended at failed · ✉ msg#255723');
    expect(shown.lines[5]).toBe('  ● t00              ▁▁▁▁▁▁  3m · done · condition · on cond · owner OP · loop guardian');
    expect(shown.lines[22]).toBe('  ● cron-job-18-a1b2 ▁▁▁▁▁▁  3m · done · condition · on cond · owner OP · from cron');
    expect(shown.ids.length).toBe(40);
  });
  test('scroll: PgDn → «20–38 / 40 · page 2/3»; G → last row selected and shown; g → back to the top', () => {
    const rows = listPageRows(24);
    expect(rows).toBe(19);
    let state: ListState = listKey(initialListState, '\u001b[6~', 40, rows).state;
    let shown = triggersListLines('SUP', triggerEntries(), TOTALS, state, NOW, 200, 24, false);
    expect(shown.lines[2]!.startsWith('  20–38 / 40 · page 2/3')).toBe(true);
    expect(shown.lines[4]).toBe('› ● cron-job-19-a1b2 ▁▁▁▁▁▁  3m · done · cron · next 08:50 · owner OP · from cron');
    state = listKey(state, 'G', 40, rows).state;
    shown = triggersListLines('SUP', triggerEntries(), TOTALS, state, NOW, 200, 24, false);
    expect(shown.lines[2]!.startsWith('  22–40 / 40 · page 3/3')).toBe(true);
    expect(shown.lines.at(-1)).toBe('› ● cron-job-39-a1b2 ▁▁▁▁▁▁  3m · done · cron · next 08:50 · owner OP · from cron');
    state = listKey(state, 'g', 40, rows).state;
    expect([state.cursor, state.top]).toEqual([0, 0]);
  });
  test('keys: ↓/j one row (window follows) · wheel three rows · n/p and digits jump by page', () => {
    let state = initialListState;
    for (let k = 0; k < 19; k++) state = listKey(state, k % 2 ? 'j' : '\u001b[B', 40, 19).state;
    expect([state.cursor, state.top]).toEqual([19, 1]);
    state = listKey(state, '\u001b[<65;10;5M', 40, 19).state;
    expect([state.cursor, state.top]).toEqual([22, 4]);
    state = listKey(state, '\u001b[<64;10;5M', 40, 19).state;
    expect([state.cursor, state.top]).toEqual([19, 1]);
    expect(listKey(initialListState, 'n', 40, 19).state).toMatchObject({ cursor: 19, top: 19 });
    expect(listKey(initialListState, '3', 40, 19).state).toMatchObject({ cursor: 38, top: 21 });
    expect(listKey(listKey(initialListState, '3', 40, 19).state, 'p', 40, 19).state).toMatchObject({ cursor: 19, top: 19 });
    expect(listKey(initialListState, 'k', 40, 19).state).toMatchObject({ cursor: 0, top: 0 });
    expect(listKey(initialListState, '\r', 40, 19).action).toBe('open');
    expect(listKey(initialListState, '\u0003', 40, 19).action).toBe('quit');
    expect(splitKeys('\u001b[<65;1;1M\u001b[<65;1;1Mj')).toEqual(['\u001b[<65;1;1M', '\u001b[<65;1;1M', 'j']);
  });
  test('filter: e = exceptions only · / search narrows · a = all again', () => {
    let state = listKey(initialListState, 'e', 40, 19).state;
    let shown = triggersListLines('SUP', triggerEntries(), TOTALS, state, NOW, 200, 24, false);
    expect(shown.ids).toEqual(['t07']);
    expect(shown.lines[2]!.startsWith('  1–1 / 1 · page 1/1 · exceptions only')).toBe(true);
    state = listKey(state, 'a', 40, 19).state;
    for (const key of ['/', 'j', 'o', 'b', '-', '2', '\r']) state = listKey(state, key, 40, 19).state;
    shown = triggersListLines('SUP', triggerEntries(), TOTALS, state, NOW, 200, 24, false);
    expect(shown.ids).toEqual(['cron-job-20-a1b2', 'cron-job-21-a1b2', 'cron-job-22-a1b2', 'cron-job-23-a1b2', 'cron-job-24-a1b2', 'cron-job-25-a1b2', 'cron-job-26-a1b2', 'cron-job-27-a1b2', 'cron-job-28-a1b2', 'cron-job-29-a1b2']);
    expect(shown.lines[2]!.startsWith('  1–10 / 10 · page 1/1 · search "job-2"')).toBe(true);
    state = listKey(state, 'e', 40, 19).state;
    expect(triggersListLines('SUP', triggerEntries(), TOTALS, state, NOW, 200, 24, false).lines[4]).toBe('  (nothing matches — a = all)');
    state = listKey(state, 'a', 40, 19).state;
    expect(triggersListLines('SUP', triggerEntries(), TOTALS, state, NOW, 200, 24, false).ids.length).toBe(40);
  });
  test('the cursor stays in range when the list shrinks (a redraw after the registry changed)', () => {
    const state = { ...initialListState, cursor: 39, top: 21 };
    const shown = triggersListLines('SUP', triggerEntries().slice(0, 5), { ...TOTALS, triggers: 5 }, state, NOW, 200, 24, false);
    expect([shown.state.cursor, shown.state.top]).toEqual([4, 0]);
    expect(shown.lines[2]!.startsWith('  1–5 / 5 · page 1/1')).toBe(true);
  });
  test('every line fits a narrow pane', () => {
    for (const width of [16, 40]) {
      for (const line of triggersListLines('SUP', triggerEntries(), TOTALS, initialListState, NOW, width, 24, true).lines) expect(Bun.stringWidth(strip(line))).toBeLessThanOrEqual(width);
      for (const line of loopAgentsListLines('SUP', agents, TOTALS, initialListState, NOW, width, 24, true).lines) expect(Bun.stringWidth(strip(line))).toBeLessThanOrEqual(width);
    }
  });
});

describe('helpers', () => {
  test('position label and attention-first order', () => {
    expect(positionLabel(30, 30, 130)).toBe('31–60 / 130 · page 2/5');
    expect(positionLabel(0, 19, 0)).toBe('0 / 0');
    expect(visibleItems([{ attention: false, haystack: 'a' }, { attention: true, haystack: 'b' }, { attention: false, haystack: 'c' }], initialListState).map((one) => one.haystack)).toEqual(['b', 'a', 'c']);
  });
  test('side list: the «⏱ triggers (M)» tab is failed when any trigger is in exception', () => {
    const facts = new Map<string, LoopFacts>([['t07', { buckets: [], lastAt: null, tone: 'error', firing: false, seat: 'OP' }], ['t00', { buckets: [], lastAt: null, tone: 'ok', firing: true, seat: 'OP' }]]);
    expect(withLoopStates([{ title: '⏱ triggers (40)', state: 'idle', workspace: 'SUP' }], facts).map((row) => row.state)).toEqual(['failed']);
    expect(withLoopStates([{ title: '⏱ triggers (40)', state: 'idle', workspace: 'SUP' }], new Map([['t00', facts.get('t00')!]])).map((row) => row.state)).toEqual(['working']);
  });
});
