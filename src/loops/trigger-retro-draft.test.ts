// OP-RETRO-STRUCTURAL — the op-retro graph writes the measured half itself and opens ONE retro turn (not a wake).
// Expectations are literals written here (rule 11): section headings, ledger path and prompt words are spelled out,
// never rebuilt from the product's own helpers.
import { Database } from 'bun:sqlite';
import { MsgStore } from '../msg/msg-store.js';
import { proxyLessonReport, fillProxyLesson } from '../msg/op-proxy-lesson.js';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { retroDraft, unfilledRetroSections } from './trigger-nodes.js';
import { appendDiverted, pendingDiverted, type DivertedEntry } from '../msg/diverted-mail.js';
import { createSelfWakeCoachFeed } from '../tui/self-wake-coach-feed.js';

const REPO = resolve(import.meta.dir, '../..');
const WINDOW = '2026-11-25T10:16:00.000Z';
let dir: string;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'retro-draft-')); mkdirSync(join(dir, 'seat', 'OP', 'retro'), { recursive: true }); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function ctx(stage: 'live' | 'shadow', measuresList: unknown[] = [{ label: '착지 1h', cmd: ['echo', '9'] }]) {
  return {
    graphId: 'op-retro', runId: 'run-x',
    input: { stage, window: WINDOW, attempt: 1, shadowDir: join(dir, 'shadow'), vars: { stateRoot: join(dir, 'state'), seatState: join(dir, 'seat') } },
    nodeInput: { seat: 'OP', file: '{seatState}/OP/retro/ELN-OP-RETRO-20261125.md', measures: measuresList },
  };
}
const fixed = () => new Date('2026-11-25T10:16:30.000Z');

describe('retro-draft node', () => {
  test('live: appends the measured draft once and queues exactly one retro turn', () => {
    const queued: DivertedEntry[] = [];
    const ran: string[][] = [];
    const out = retroDraft(ctx('live', [
      { label: '착지 1h', cmd: ['probe', '{seatState}/x'] },
      { label: '우편 1h', cmd: ['probe-fail'] },
    ]), {
      now: fixed,
      run: (cmd) => { ran.push(cmd); return cmd[0] === 'probe' ? { status: 0, stdout: '11\n', stderr: '' } : { status: 3, stdout: '', stderr: 'jq: boom\n' }; },
      enqueueTurn: (e) => queued.push(e),
    });
    expect(out).toMatchObject({ outcome: 'ok', drafted: true, shadow: false });
    expect(ran[0]).toEqual(['probe', join(dir, 'seat', 'x')]);
    const text = readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'), 'utf8');
    expect(text).toContain('<!-- op-retro window=2026-11-25T10:16:00.000Z -->');
    expect(text).toContain('- 착지 1h: 11');
    expect(text).toContain('- 우편 1h: (측정 실패 · exit 3 · jq: boom)');
    expect(text).toContain('- 원인 가설: ');
    expect(text).toContain('- 다음 손잡이: ');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ seat: 'OP', from: 'graph:op-retro', kind: 'retro' });
    expect(queued[0]!.body).toContain('원인 가설');
    expect(queued[0]!.body).toContain('다음 손잡이');
    // second attempt in the same window: no duplicate section, no second turn
    const again = retroDraft(ctx('live'), { now: fixed, run: () => ({ status: 0, stdout: '1', stderr: '' }), enqueueTurn: (e) => queued.push(e) });
    expect(again).toMatchObject({ outcome: 'ok', drafted: false });
    expect(readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'), 'utf8').split('op-retro window=').length).toBe(2);
    expect(queued).toHaveLength(1);
  });

  test('failed enqueue retries in the same window and does not duplicate the draft or successful turn', () => {
    const queued: DivertedEntry[] = [];
    const deps = { now: fixed, run: () => ({ status: 0, stdout: '1', stderr: '' }), enqueueTurn: () => { throw new Error('queue unavailable'); } };
    expect(retroDraft(ctx('live'), deps)).toMatchObject({ outcome: 'fail', drafted: true });
    const retry = { ...deps, enqueueTurn: (entry: DivertedEntry) => { queued.push(entry); } };
    expect(retroDraft(ctx('live'), retry)).toMatchObject({ outcome: 'ok', drafted: false, turn: 'retro-turn requeued' });
    expect(retroDraft(ctx('live'), retry)).toMatchObject({ outcome: 'ok', drafted: false });
    expect(queued).toHaveLength(1);
    const text = readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'), 'utf8');
    expect(text.split('op-retro window=').length).toBe(2);
  });

  test('large proxy retros preserve 50 cards and the complete op-eval first line', () => {
    const store = new MsgStore(join(dir, 'messages.db'));
    const db = new Database(join(dir, 'messages.db'));
    try {
      const ids = Array.from({ length: 50 }, (_, i) => store.post({
        from: 'CLAUDE-OP', to: 'OP',
        body: `[Claude OP 대행] 회고 ${i}\n놓친 이유: ${'긴입력'.repeat(100)}-${i}\n다음 감지 신호: 신호-${i}\n행동: 점검-${i}`,
      }, { dedupe: false }).id);
      const firstLine = `평가시작-${'긴평가'.repeat(1000)}-평가끝`;
      const out = retroDraft(ctx('live', [{ label: '6능력·바탕(op-eval)', cmd: ['probe'] }]), {
        now: fixed, run: () => ({ status: 0, stdout: `${firstLine}\n둘째 줄 제외`, stderr: '' }),
        enqueueTurn: () => {}, proxyReport: (now) => proxyLessonReport(db, now),
      });
      expect(out).toMatchObject({ outcome: 'ok', drafted: true });
      const text = readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'), 'utf8');
      expect(text).toContain(`- 6능력·바탕(op-eval): ${firstLine}\n`);
      expect(text).not.toContain('둘째 줄 제외');
      expect(text.match(/^- 대행 교훈 msg:/gm)).toHaveLength(50);
      expect(text).toContain('누적 50건');
      for (const [i, id] of ids.entries()) {
        expect(text).toContain(`- 대행 교훈 msg:${id}:`);
        expect(text).toContain(`${'긴입력'.repeat(100)}-${i} · 다음 신호 신호-${i} · 행동 점검-${i}`);
      }
      console.log(`BEGIN LARGE RETRO RAW\n${text}\nEND LARGE RETRO RAW`);
    } finally { db.close(); store.close(); }
  });

  test('next retro reads actual later mail signal from rescan and instructs OP to fill', () => {
    const path = join(dir, 'messages.db');
    const store = new MsgStore(path);
    const proxy = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] blocked' }, { dedupe: false });
    const db = new Database(path);
    try {
      const queued: DivertedEntry[] = [];
      const deps = { now: fixed, run: () => ({ status: 0, stdout: '9', stderr: '' }), enqueueTurn: (e: DivertedEntry) => queued.push(e), proxyReport: (now: Date) => proxyLessonReport(db, now) };
      retroDraft(ctx('live'), deps);
      expect(queued[0]!.body).toContain('op-proxy-lesson.ts fill');
      fillProxyLesson(db, proxy.id, 'missed queue', 'queue-recovered', 'check queue');
      const signal = store.post({ from: 'TC', to: 'OP', body: 'queue-recovered' }, { dedupe: false });
      // The simulated review clock is fixed; keep the observed mail inside that window.
      db.query('UPDATE msg_messages SET created_at=? WHERE id=?').run('2026-11-25T10:16:20.000Z', signal.id);
      const next = ctx('live'); next.input.window = '2026-11-25T11:16:00.000Z';
      retroDraft(next, deps);
      const text = readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'), 'utf8');
      expect(text).toContain(`관측 msg:${signal.id}`);
      expect(text).toContain('누적 1건');
    } finally { db.close(); store.close(); }
  });

  test('op-eval contributes only its first nonempty line to the retro', () => {
    retroDraft(ctx('live', [{ label: '6능력·바탕(op-eval)', cmd: ['probe'] }]), {
      now: fixed, run: () => ({ status: 0, stdout: '\n점검 한 줄\n긴 상세\n', stderr: '' }), enqueueTurn: () => {},
    });
    const text = readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'), 'utf8');
    expect(text).toContain('- 6능력·바탕(op-eval): 점검 한 줄');
    expect(text).not.toContain('긴 상세');
  });

  test('a retro without the four evidence and action fields remains unfilled', () => {
    const out = retroDraft(ctx('live'), { now: fixed, run: () => ({ status: 0, stdout: '9', stderr: '' }), enqueueTurn: () => {} });
    expect(out.outcome).toBe('ok');
    const file = join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md');
    let text = readFileSync(file, 'utf8');
    for (const field of ['저해 근거 ID', '구조 가설', '이번 실행 행동', '이전 행동 결과']) expect(text).toContain(`- ${field}: `);
    text = text.replace('- 원인 가설: ', '- 원인 가설: 지연')
      .replace('- 다음 손잡이: ', '- 다음 손잡이: 수리')
      .replace('- 저해 근거 ID: ', '- 저해 근거 ID: msg-1')
      .replace('- 구조 가설: ', '- 구조 가설: 누락')
      .replace('- 이전 행동 결과: ', '- 이전 행동 결과: 실패');
    expect(unfilledRetroSections(text)).toHaveLength(1);
    expect(unfilledRetroSections(text.replace('- 이번 실행 행동: ', '- 이번 실행 행동: 없음'))).toHaveLength(1);
    expect(unfilledRetroSections(text.replace('- 이번 실행 행동: ', '- 이번 실행 행동: 센서 설치'))).toHaveLength(0);
  });

  test('shadow: writes the draft (goal file updated) but only a receipt of the turn', () => {
    const queued: DivertedEntry[] = [];
    const out = retroDraft(ctx('shadow'), { now: fixed, run: () => ({ status: 0, stdout: '9', stderr: '' }), enqueueTurn: (e) => queued.push(e) });
    expect(out).toMatchObject({ outcome: 'ok', drafted: true, shadow: true });
    expect(queued).toHaveLength(0);
    const receipt = JSON.parse(readFileSync(join(dir, 'shadow', '2026-11-25T10_16_00.000Z.json'), 'utf8')) as { wouldOpenTurn: { kind: string } };
    expect(receipt.wouldOpenTurn.kind).toBe('retro');
    expect(existsSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261125.md'))).toBe(true);
  });

  test('a failed enqueue is a node failure (the trigger retries), the draft stays', () => {
    const out = retroDraft(ctx('live'), { now: fixed, run: () => ({ status: 0, stdout: '9', stderr: '' }), enqueueTurn: () => { throw new Error('disk full'); } });
    expect(out).toMatchObject({ outcome: 'fail', drafted: true });
    expect(String(out.error)).toContain('disk full');
  });

  test('pulse edges bypass retro and the independent hourly graph owns the four measurements', () => {
    const pulse = parseYaml(readFileSync(join(REPO, 'graphs/triggers/op-pulse.yaml'), 'utf8'));
    const hourly = parseYaml(readFileSync(join(REPO, 'graphs/triggers/op-hourly-retro.yaml'), 'utf8'));
    expect(pulse.nodes.some((node: { recipe?: string }) => node.recipe === 'cmd:trigger-retro-draft')).toBe(false);
    expect(pulse.edges.map((edge: { map: Record<string, string> }) => edge.map)).toEqual([
      { turn: 'turn', green: 'done', fail: 'failed', error: 'failed' },
      { ok: 'done', fail: 'failed', error: 'failed' },
    ]);
    expect(hourly.nodes[0].input.measures).toHaveLength(4);
    const recipes = parseYaml(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    expect(recipes['trigger-retro-draft']!.command).toContain('trigger-nodes.ts" retro-draft');
  });

  for (const seed of [1, 2, 3]) {
    test(`SIM seed ${seed}: every: hour — pulses at 15-min cadence draft one retro per clock hour, one retro turn each`, () => {
      const queued: DivertedEntry[] = [];
      // KST 19:0x → 20:5x, pulses every 15 min starting at a seed-shifted minute; windows are the pulse fire minutes
      const startMs = Date.parse('2026-11-26T10:00:00.000Z') + seed * 4 * 60_000;
      for (let i = 0; i < 8; i++) {
        const at = new Date(startMs + i * 15 * 60_000);
        const c = { graphId: 'op-pulse', runId: `p${i}`,
          input: { stage: 'live' as const, window: at.toISOString(), attempt: 1, shadowDir: join(dir, 'shadow'), vars: { stateRoot: join(dir, 'state'), seatState: join(dir, 'seat') } },
          nodeInput: { seat: 'OP', every: 'hour', file: '{seatState}/OP/retro/ELN-OP-RETRO-hourly.md', measures: [{ label: '착지 1h', cmd: ['echo', '9'] }] } };
        retroDraft(c, { now: () => new Date(at.getTime() + 20_000), run: () => ({ status: 0, stdout: `${i}`, stderr: '' }), enqueueTurn: (e) => queued.push(e) });
      }
      const text = readFileSync(join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-hourly.md'), 'utf8');
      const hours = [...text.matchAll(/<!-- op-retro hour=([^ ]+) -->/g)].map((m) => m[1]);
      // 8 pulses × 15 min starting 19:04–19:12 KST span two clock hours (19 and 20) → exactly two drafts and two turns.
      // (the hour key follows the host clock zone; two distinct keys whatever the zone)
      expect(hours).toHaveLength(2);
      expect(new Set(hours).size).toBe(2);
      expect(queued).toHaveLength(2);
      expect(text).not.toContain('op-retro window=');
    });
  }
});

// RETRO-JUDGMENT-CARRY (대표 11-29 05:5x) — 11-29 night: 3 of 6 drafts (02:02 · 03:06 · 05:02) kept both judgement lines blank and
// nothing noticed. The next draft counts them and its one turn carries them (no new agent · no mail).
describe('retro-draft carries earlier blank judgement lines into the next turn', () => {
  const draft = (clock: string, hyp: string, knob: string) =>
    `\n## ${clock} 매시 회고 초안 (graph op-pulse · live)\n<!-- op-retro hour=2026-11-29T${clock.slice(0, 2)} -->\n### 실측 (그래프가 잰 것)\n- 착지 1h(main first-parent): 1\n### OP 판단 (OP 가 한 줄씩)\n- 원인 가설: ${hyp}\n- 다음 손잡이: ${knob}\n`;

  test('unfilledRetroSections: a section with either line blank is listed by its clock · filled ones are not', () => {
    const text = draft('00:14', '착지 1/h — 수행선 인수가 병목', '복구선 1건 병합') + draft('02:02', '', '') + draft('03:06', '판정 대기', '') + draft('04:06', '가설', '손잡이');
    expect(unfilledRetroSections(text)).toEqual(['02:02', '03:06']);
    expect(unfilledRetroSections('')).toEqual([]);
    expect(unfilledRetroSections('# 다른 파일\n- 원인 가설: \n')).toEqual([]);
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`SIM seed ${seed}: blank drafts before this hour → one fact line in the new draft ⊕ the same one turn names them · filled → no line`, () => {
      const queued: DivertedEntry[] = [];
      const file = join(dir, 'seat', 'OP', 'retro', 'ELN-OP-RETRO-20261129.md');
      // seed picks which of the earlier hours stayed blank (always at least one, never all)
      const clocks = ['00:14', '01:14', '02:02', '03:06', '04:06'];
      const blank = clocks.filter((_, i) => (i + seed) % 2 === 0);
      writeFileSync(file, clocks.map((c) => (blank.includes(c) ? draft(c, '', '') : draft(c, '가설 한 줄', '손잡이 한 줄'))).join(''));
      const c = { graphId: 'op-pulse', runId: `s${seed}`,
        input: { stage: 'live' as const, window: '2026-11-28T20:02:00.000Z', attempt: 1, shadowDir: join(dir, 'shadow'), vars: { stateRoot: join(dir, 'state'), seatState: join(dir, 'seat') } },
        nodeInput: { seat: 'OP', every: 'hour', file: '{seatState}/OP/retro/ELN-OP-RETRO-20261129.md', measures: [{ label: '착지 1h', cmd: ['echo', '1'] }] } };
      const out = retroDraft(c, { now: () => new Date('2026-11-28T20:02:20.000Z'), run: () => ({ status: 0, stdout: '1', stderr: '' }), enqueueTurn: (e) => queued.push(e) });
      expect(out).toMatchObject({ outcome: 'ok', drafted: true, unfilled: blank });
      const text = readFileSync(file, 'utf8');
      expect(text).toContain(`- 지난 판단 빈칸: ${blank.length} (${blank.join(' · ')}) — 이번 회고 턴이 같이 채운다`);
      expect(queued).toHaveLength(1);
      expect(queued[0]!.body).toContain(`같은 파일의 지난 초안 ${blank.length}개(${blank.join(' · ')})도 판단 두 줄이 비어 있다`);
      // OP fills every line → the next hour's draft carries nothing (the new draft's own blank lines count only from then on)
      writeFileSync(file, clocks.map((cl) => draft(cl, '가설', '손잡이')).join(''));
      const next = retroDraft({ ...c, input: { ...c.input, window: '2026-11-28T21:02:00.000Z' } },
        { now: () => new Date('2026-11-28T21:02:20.000Z'), run: () => ({ status: 0, stdout: '1', stderr: '' }), enqueueTurn: (e) => queued.push(e) });
      expect(next).toMatchObject({ outcome: 'ok', drafted: true, unfilled: [] });
      expect(readFileSync(file, 'utf8')).not.toContain('지난 판단 빈칸');
      expect(queued[1]!.body).not.toContain('지난 초안');
    });
  }
});

describe('TUI feed opens the retro turn through the internal-turn door, never the wake scheduler', () => {
  const entry = (at: string): DivertedEntry => ({ seat: 'OP', from: 'graph:op-retro', kind: 'retro', body: 'RETRO-PROMPT', at });

  test('refused while busy → kept; opened when idle → taken; the wake scheduler is never used', () => {
    const root = join(dir, 'diverted');
    appendDiverted('retro-turn', entry('2026-11-25T10:16:30.000Z'), root);
    let now = Date.parse('2026-11-25T10:17:00.000Z');
    let idle = false;
    const opened: string[] = [];
    const armed: string[] = [];
    const feed = createSelfWakeCoachFeed({ seat: 'OP', root, now: () => now, log: () => {}, enqueuePassive: () => {},
      schedule: (reason) => { armed.push(reason); return true; },
      openRetroTurn: (prompt) => { if (!idle) return false; opened.push(prompt); return true; } });
    expect(feed.tick()).toEqual({ wakes: 0, coach: 0, folded: 0, retro: 0 });
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(1);
    idle = true; now += 30_000;
    expect(feed.tick()).toEqual({ wakes: 0, coach: 0, folded: 0, retro: 1 });
    expect(opened).toEqual(['RETRO-PROMPT']);
    expect(armed).toEqual([]);
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(0);
  });

  test('two queued retro turns open one per tick; one older than 90 min is dropped with a line', () => {
    const root = join(dir, 'diverted');
    appendDiverted('retro-turn', entry('2026-11-25T08:00:00.000Z'), root);
    appendDiverted('retro-turn', entry('2026-11-25T10:16:00.000Z'), root);
    appendDiverted('retro-turn', entry('2026-11-25T10:17:00.000Z'), root);
    const passive: string[] = [];
    const opened: string[] = [];
    const feed = createSelfWakeCoachFeed({ seat: 'OP', root, now: () => Date.parse('2026-11-25T10:18:00.000Z'), log: () => {},
      enqueuePassive: (l) => passive.push(l), schedule: () => true, openRetroTurn: (p) => { opened.push(p); return true; } });
    expect(feed.tick().retro).toBe(1);
    expect(opened).toHaveLength(1);
    expect(passive.join('\n')).toContain('dropped 1 graph retro turns');
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(1);
    expect(feed.tick().retro).toBe(1);
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(0);
  });

  test('a TUI without the retro door leaves the ledger untouched', () => {
    const root = join(dir, 'diverted');
    appendDiverted('retro-turn', entry('2026-11-25T10:16:00.000Z'), root);
    const feed = createSelfWakeCoachFeed({ seat: 'OP', root, now: () => Date.parse('2026-11-25T10:17:00.000Z'), log: () => {}, enqueuePassive: () => {}, schedule: () => true });
    expect(feed.tick().retro).toBe(0);
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(1);
    writeFileSync(join(dir, 'unused'), '');
  });
});


test('hourly graph expands the seat path inside both shell measures', () => {
  const graph = parseYaml(readFileSync(join(REPO, 'graphs/triggers/op-hourly-retro.yaml'), 'utf8'));
  const ran: string[][] = [];
  const c = ctx('live', graph.nodes[0].input.measures);
  retroDraft(c, { now: fixed, run: (cmd) => { ran.push(cmd); return { status: 0, stdout: '1', stderr: '' }; }, enqueueTurn: () => {} });
  expect(ran[1]![2]).toContain(`git -C '${join(dir, 'seat')}/../repo.git'`);
  expect(ran[2]![2]).toContain(`cd '${join(dir, 'seat')}/../repo.git'`);
});

test('hourly graph is independent and writes a per-window receipt even when pulse already drafted', () => {
  const graph = parseYaml(readFileSync(join(REPO, 'graphs/triggers/op-hourly-retro.yaml'), 'utf8'));
  expect(graph.loop.trigger.cron).toBe('11 * * * *');
  expect(graph.nodes[0].input.skip_night).toBeUndefined();
  const c = ctx('live');
  const queued: DivertedEntry[] = [];
  const deps = { now: fixed, run: () => ({ status: 0, stdout: '1', stderr: '' }), enqueueTurn: (e: DivertedEntry) => queued.push(e) };
  const hourly = { ...c, nodeInput: { ...c.nodeInput, every: 'hour' } };
  expect(retroDraft(hourly, deps)).toMatchObject({ outcome: 'ok', drafted: true });
  const next = { ...hourly, input: { ...c.input, window: '2026-11-25T10:17:00.000Z' }, nodeInput: { ...hourly.nodeInput, receipt: '{stateRoot}/loops/op-hourly-retro.jsonl' } };
  expect(graph.nodes[0].input.every).toBe('hour');
  expect(retroDraft(next, deps)).toMatchObject({ outcome: 'ok', drafted: false });
  expect(queued).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(dir, 'state/loops/op-hourly-retro.jsonl'), 'utf8').trim())).toMatchObject({ window: '2026-11-25T10:17:00.000Z', outcome: 'ok' });
});

test('an hourly retry crossing the hour recovers the scheduled draft', () => {
  const graph = parseYaml(readFileSync(join(REPO, 'graphs/triggers/op-hourly-retro.yaml'), 'utf8'));
  const c = {
    ...ctx('live'),
    graphId: 'op-hourly-retro',
    nodeInput: graph.nodes[0].input,
  };
  const deps = { run: () => ({ status: 0, stdout: '1', stderr: '' }), proxyReport: () => [] };
  const first = retroDraft(c, {
    ...deps, now: fixed, enqueueTurn: () => { throw new Error('queue unavailable'); },
  });
  expect(first).toMatchObject({ outcome: 'fail', drafted: true });
  const queued: DivertedEntry[] = [];
  const retry = retroDraft(c, {
    ...deps, now: () => new Date('2026-11-25T11:01:00.000Z'), enqueueTurn: (entry) => queued.push(entry),
  });
  expect(retry).toMatchObject({ outcome: 'ok', drafted: false, file: first.file, turn: 'retro-turn requeued' });
  expect(queued).toHaveLength(1);
});
