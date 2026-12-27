import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, setItem } from '../../release-loop/checklist.js';
import { writeSchedule } from '../../release-loop/feature-store.js';
import { writeRoster } from '../work-pull/index.js';
import { dispatchOnce, fileDeskStore, submit } from './index.js';
import { loadJobKinds } from './live.js';

test('dispatch refreshes scoped cell ranks and ignores stale versions, closed cells and bare mail references', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-roster-'));
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  try {
    setElanousConfigDir(root, 'programmatic');
    const version = '0.4.1';
    const now = Date.UTC(2026, 11, 19);
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(root, 'desk'), () => now);
    const ask = (pr: string, fields: Record<string, string> = {}) => submit(store, kinds, {
      kind: 'pregate-light', by: 'OP', params: { pr, head: 'a'.repeat(40), ...fields },
    }, now + Number(pr));
    const launched: string[] = [];
    const pass = (free: number) => dispatchOnce(store, kinds, {
      rosterRoot: root, nowMs: now + 100, runnerHost: 'runner', alive: () => true, kill: () => {},
      room: () => [{ host: 'worker', free }], launch: job => { launched.push(job.params.pr!); return 123; },
    });
    ask('1');
    ask('2');
    ask('3', { version: '0.4.2', cell: 'OPEN-CELL' });
    ask('4', { version, cell: 'CLOSED-CELL' });
    ask('5', { version, cell: 'OPEN-CELL' });
    ask('6', { p0: '1' });
    pass(1);
    expect(launched).toEqual(['6']);
    ask('7', { version, cell: 'RANKED-P1', p0: '1' });
    ask('8', { version, cell: 'BOARD-P0' });
    ask('9', { p0: '1' }); // the same tier as the board's P0, and asked for by name: first
    writeSchedule(version, { cutAt: new Date(now + 60_000).toISOString() }, 'OP', root);
    for (const id of ['CLOSED-CELL', 'OPEN-CELL']) addItem(version, { id, title: id, doneCriterion: 'pregate green' });
    setItem(version, 'CLOSED-CELL', { status: 'done', evidence: 'PR #4' }, 'OP');
    setItem(version, 'OPEN-CELL', { evidence: 'seat mail #2' }, 'OP');
    addItem(version, { id: 'RANKED-P1', title: 'Earlier rank', priority: 'P1', doneCriterion: 'pregate green' });
    addItem(version, { id: 'BOARD-P0', title: 'Later rank', priority: 'P0', doneCriterion: 'pregate green' });
    writeRoster(root, { version, cells: ['CLOSED-CELL', 'OPEN-CELL', 'RANKED-P1', 'BOARD-P0'], by: 'OP', nowMs: now });
    // one tick starts a bounded number (job-kinds admission.new_per_tick): the order holds across ticks
    for (let tick = 0; tick < 9 && launched.length < 9; tick++) pass(9);
    expect(launched).toEqual(['6', '9', '8', '7', '5', '1', '2', '3', '4']);
  } finally {
    resetElanousConfigDir();
    if (previous) setElanousConfigDir(previous, source);
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
