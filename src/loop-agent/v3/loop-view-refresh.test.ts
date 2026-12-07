import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { boardRefreshes } from '../../tui/board-terminal.js';
import { withSimClock } from '../../ux-sim/fake-clock.js';
import { loopHistoryKey, loopViewBoardOptions, loopViewSession } from './loop-view-cli.js';
import { loadLoopViewPolicy } from './loop-view.js';

test('idle age redraws only paint and 50 mail writes coalesce into one agent collect', async () => {
  await withSimClock(new Date('2026-12-07T00:00:00Z'), clock => {
    const home = '/state/loop-agents/steward-mail';
    const options = loopViewBoardOptions(loadLoopViewPolicy(), () => home, '/state/msg/messages.db', ['COS', 'COS-VOICE']);
    let collects = 0;
    let paints = 0;
    const watch = boardRefreshes({ refresh: () => { collects++; } }, options, () => { paints++; }, () => {});
    const timer = setInterval(() => { void watch.tick(); }, options.tickMs);
    try {
      clock.tick(60_000);
      expect(collects).toBe(0);
      expect(paints).toBe(2);

      for (let n = 0; n < 50; n++) {
        watch.event('/state/msg', 'messages.db-wal');
        watch.event('/state/msg/inbox', 'OP.bell');
        watch.event(dirname(home), 'dsp');
        clock.tick(40);
      }
      expect(collects).toBe(0);

      for (let n = 0; n < 50; n++) {
        watch.event('/state/msg', 'messages.db-wal');
        watch.event('/state/msg/inbox', n % 2 ? 'COS.bell' : 'COS-VOICE.bell');
        clock.tick(40);
      }
      expect(collects).toBe(1);
      expect(paints).toBe(3);
      clock.tick(2000);
      expect(collects).toBe(1);
    } finally {
      clearInterval(timer);
      watch.close();
    }
  });
});

test('a mail refresh keeps the dump cached, but an agent journal append reloads it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loop-view-refresh-'));
  try {
    const home = join(root, 'loop-agents', 'steward-mail');
    const journal = join(home, 'journal', '2026-12-07.jsonl');
    mkdirSync(dirname(journal), { recursive: true });
    writeFileSync(journal, '');
    const tick = new Date('2026-12-07T00:00:00Z');
    writeFileSync(join(home, 'state.json'), JSON.stringify({ lastTickAt: tick.toISOString() }));
    let now = tick;
    let loads = 0;
    const session = loopViewSession({
      target: 'steward-mail', cardsRoot: resolve(import.meta.dir, '../../../graphs/loop-agents'), stateRoot: root,
      policy: loadLoopViewPolicy(), mail: null, now: () => now,
      history: { key: () => loopHistoryKey(home, [journal]), load: async () => { loads++; return null; } },
    });
    session.refresh();
    await session.historyReady();
    expect(session.snapshot()?.id).toBe('steward-mail');
    expect(session.frame(120, 24).join('\n')).toContain('마지막 틱 0분 전');
    now = new Date(tick.getTime() + 60_000);
    expect(session.frame(120, 24).join('\n')).toContain('마지막 틱 1분 전');
    expect(session.snapshot()?.ageMin).toBe(0);
    expect(loads).toBe(1);
    session.refresh();
    await session.historyReady();
    expect(loads).toBe(1);
    appendFileSync(journal, '{}\n');
    session.refresh();
    await session.historyReady();
    expect(loads).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
